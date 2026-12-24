// PGlite schema for the Measurement Intelligence tests: the measurement health fixture plus stubs of the log tables
// (only the columns and policies the migrations read, matching prod) and the PR 0 / PR 1 / PR 2 migrations.
import { readdirSync, readFileSync } from 'node:fs';
import { measurementDb, asUser, OWNER, OTHER, S1, S2 } from './measurement-fixture.mjs';

export { asUser, OWNER, OTHER, S1, S2 };
export const ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
export const INTEL_MIGRATIONS = ['_ga4_external_conversions.sql', '_site_change_log.sql', '_measurement_series.sql', '_ga4_run_contract.sql', '_measurement_series_collectors.sql', '_measurement_incidents.sql'];
const own = `site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())`;

/** upTo = how many of INTEL_MIGRATIONS to load (Task 2 tests run before the series migration exists). */
export async function intelDb({ upTo = INTEL_MIGRATIONS.length } = {}) {
  const pg = await measurementDb();
  await pg.exec(`
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE
      SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
    ALTER TABLE public.sites ADD COLUMN tracking_mode text NOT NULL DEFAULT 'full',
      ADD COLUMN aggregate_enabled_at timestamptz, ADD COLUMN reported_channel_enabled_at timestamptz,
      ADD COLUMN consent_setup text, ADD COLUMN consent_cmp text, ADD COLUMN banner_language text DEFAULT 'auto',
      ADD COLUMN session_timeout_minutes integer, ADD COLUMN ga_property_id text;
    CREATE POLICY own_update ON public.sites FOR UPDATE TO authenticated USING (user_id = auth.uid());
    GRANT UPDATE ON public.sites TO authenticated;
    ALTER TABLE public.conversion_events ADD COLUMN event_type text;

    CREATE TABLE public.gdpr_settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid UNIQUE REFERENCES public.sites(id) ON DELETE CASCADE,
      cookie_consent_enabled boolean DEFAULT true, support_gpc boolean DEFAULT true, cookiefree_mode boolean DEFAULT false,
      cookiefree_method text DEFAULT 'fingerprint', anonymize_ip boolean DEFAULT true, data_retention_days integer DEFAULT 365,
      heatmap_tracking_enabled boolean DEFAULT true, click_to_load_enabled boolean DEFAULT true, contact_email text);
    ALTER TABLE public.gdpr_settings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.gdpr_settings FOR ALL TO authenticated USING (${own}) WITH CHECK (${own});
    GRANT ALL ON public.gdpr_settings TO authenticated;

    CREATE TABLE public.site_jurisdiction_tighten (site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
      purpose text NOT NULL, setting text NOT NULL CHECK (setting IN ('opt_in', 'off')), set_by uuid,
      set_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (site_id, purpose));
    ALTER TABLE public.site_jurisdiction_tighten ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.site_jurisdiction_tighten FOR ALL TO authenticated USING (${own}) WITH CHECK (${own});
    GRANT ALL ON public.site_jurisdiction_tighten TO authenticated;

    -- As 20261221000001_ga_property_guard.sql: service role only.
    CREATE TABLE public.ga_property_changes (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, old_property_id text, new_property_id text,
      changed_by uuid, changed_role text, changed_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE public.ga_property_changes ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.ga_property_changes FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON public.ga_property_changes TO service_role;

    CREATE TABLE public.site_legal_profile_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, establishment_country text, markets text[],
      answers jsonb, changed_by uuid, changed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.policy_confirmations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, user_id uuid, consent_setup text NOT NULL,
      tracking_mode text NOT NULL, marketing boolean NOT NULL DEFAULT false, policy_url text,
      checklist_version text NOT NULL, checklist jsonb NOT NULL DEFAULT '{}', confirmed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.server_log_imports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, filename text NOT NULL, log_format text NOT NULL,
      total_lines integer DEFAULT 0, processed_lines integer DEFAULT 0, failed_lines integer DEFAULT 0,
      status text DEFAULT 'processing', error_message text, created_at timestamptz DEFAULT now(), completed_at timestamptz);
    ALTER TABLE public.site_legal_profile_log ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.policy_confirmations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.server_log_imports ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.site_legal_profile_log FOR SELECT TO authenticated USING (${own});
    CREATE POLICY own ON public.policy_confirmations FOR SELECT TO authenticated USING (${own});
    CREATE POLICY own ON public.server_log_imports FOR SELECT TO authenticated USING (${own});
    GRANT SELECT ON public.site_legal_profile_log, public.policy_confirmations, public.server_log_imports TO authenticated;

    -- Same as 20261231200012_site_timezone.sql.
    CREATE FUNCTION public.use_site_timezone(p_site_id uuid) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER
      SET search_path = '' AS $$
    DECLARE v_tz text := public.site_tz(p_site_id);
    BEGIN PERFORM pg_catalog.set_config('TimeZone', v_tz, true); RETURN v_tz; END; $$;
  `);
  const files = readdirSync(MIG);
  for (const suffix of INTEL_MIGRATIONS.slice(0, upTo)) {
    const f = files.find((n) => n.endsWith(suffix));
    if (!f) throw new Error(`migration *${suffix} missing`);
    await pg.exec(readFileSync(new URL(f, MIG), 'utf8'));
  }
  return pg;
}
