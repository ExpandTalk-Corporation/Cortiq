-- Harden IP truncation (2026-11-29).
--
-- public.anonymize_ip() returned its input unchanged when the text did not match its IPv4/IPv6 regexes,
-- so "203.0.113.7:443", "::ffff:203.0.113.7" or a forwarded-for list could be stored in full. It now parses
-- the address as inet and returns host(network(set_masklen(..))): IPv4 /24, IPv6 /48, IPv4-mapped IPv6 as
-- IPv4. Anything that does not parse becomes NULL, never the input. Same rule as
-- supabase/functions/_shared/ip.ts (tests/foundation/ip-anonymize.test.mjs keeps them equal).
--
-- The trigger now runs on INSERT and on UPDATE of ip_address on every table with an IP column, including
-- security_audit_log and the citation archive, which had none. Existing rows are re-truncated: this turns
-- the ~100 IPv6 rows stored as /64 into /48, which is what the DPA and privacy policy state.

CREATE OR REPLACE FUNCTION public.anonymize_ip(ip_address text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  s text := btrim(split_part(coalesce(ip_address, ''), ',', 1));
  addr inet;
BEGIN
  -- "[2001:db8::1]:443" and "203.0.113.7:80" → the bare address
  s := regexp_replace(s, '^\[([^]]+)\](:[0-9]+)?$', '\1');
  s := regexp_replace(s, '^([0-9]{1,3}(\.[0-9]{1,3}){3}):[0-9]+$', '\1');
  IF s = '' THEN
    RETURN NULL;
  END IF;

  BEGIN
    addr := s::inet;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;

  IF family(addr) = 6 AND addr <<= '::ffff:0:0/96'::inet THEN
    addr := '0.0.0.0'::inet + (addr - '::ffff:0.0.0.0'::inet);
  END IF;

  RETURN host(network(set_masklen(addr, CASE family(addr) WHEN 4 THEN 24 ELSE 48 END)));
END;
$$;

CREATE OR REPLACE FUNCTION public.auto_anonymize_ip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.ip_address := public.anonymize_ip(NEW.ip_address);
  RETURN NEW;
END;
$$;

-- cloudflare_traffic keeps its truncated IP in ip_subnet.
CREATE OR REPLACE FUNCTION public.auto_anonymize_ip_subnet()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.ip_subnet := public.anonymize_ip(NEW.ip_subnet);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_anonymize_ip() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auto_anonymize_ip_subnet() FROM PUBLIC, anon, authenticated;

-- An explicit list: the project is shared with other apps, so never every table that has an ip_address column.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ai_bot_traffic', 'ai_bot_traffic_citation_archive_20261212', 'consent_validations', 'cookie_consents',
    'event_debug_log', 'form_sessions', 'heatmap_data', 'security_audit_log', 'tracking_sessions'
  ] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'trigger_anonymize_ip_' || t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'auto_anonymize_ip_' || t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS anonymize_ip_address ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER anonymize_ip_address BEFORE INSERT OR UPDATE OF ip_address ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.auto_anonymize_ip()', t);
    EXECUTE format(
      'UPDATE public.%I SET ip_address = public.anonymize_ip(ip_address) '
      'WHERE ip_address IS DISTINCT FROM public.anonymize_ip(ip_address)', t);
  END LOOP;

  IF to_regclass('public.cloudflare_traffic') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS anonymize_ip_subnet ON public.cloudflare_traffic;
    CREATE TRIGGER anonymize_ip_subnet BEFORE INSERT OR UPDATE OF ip_subnet ON public.cloudflare_traffic
      FOR EACH ROW EXECUTE FUNCTION public.auto_anonymize_ip_subnet();
    UPDATE public.cloudflare_traffic SET ip_subnet = public.anonymize_ip(ip_subnet)
      WHERE ip_subnet IS DISTINCT FROM public.anonymize_ip(ip_subnet);
  END IF;
END;
$$;
