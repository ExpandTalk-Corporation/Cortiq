// tests/foundation/site-timezone.test.mjs
// sites.timezone + the SQL helpers (migration 20261231200012) and the read RPCs that switch to the
// site's zone (20261231200013). Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const MIG = '../../supabase/migrations/';
const TZ_MIG = read(`${MIG}20261231200012_site_timezone.sql`);
const RPC_MIG = read(`${MIG}20261231200013_site_timezone_read_rpcs.sql`);

const STO_SITE = '11111111-1111-4111-8111-111111111111';
const UTC_SITE = '22222222-2222-4222-8222-222222222222';

async function db() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
  `);
  await pg.exec(TZ_MIG);
  await pg.exec(`INSERT INTO public.sites (id, timezone) VALUES ('${STO_SITE}', 'Europe/Stockholm');
                 INSERT INTO public.sites (id) VALUES ('${UTC_SITE}');`);
  return pg;
}
const one = async (pg, sql) => Object.values((await pg.query(sql)).rows[0])[0];

test('sites.timezone defaults to UTC and rejects non-IANA names', async () => {
  const pg = await db();
  try {
    assert.equal(await one(pg, `SELECT timezone FROM public.sites WHERE id = '${UTC_SITE}'`), 'UTC');
    for (const bad of ['CET', 'UTC+3', 'Europe/Nowhere', 'posix/Europe/Stockholm', '']) {
      await assert.rejects(pg.query(`UPDATE public.sites SET timezone = '${bad}' WHERE id = '${UTC_SITE}'`), bad);
    }
    await pg.query(`UPDATE public.sites SET timezone = 'America/New_York' WHERE id = '${UTC_SITE}'`);
    assert.equal(await one(pg, `SELECT public.site_tz('${UTC_SITE}')`), 'America/New_York');
    assert.equal(await one(pg, `SELECT public.site_tz('33333333-3333-4333-8333-333333333333')`), 'UTC');
  } finally { await pg.close(); }
});

test('site_day follows local days across Stockholm DST', async () => {
  const pg = await db();
  try {
    const day = (ts, site = STO_SITE) => one(pg, `SELECT public.site_day('${site}', '${ts}')::text`);
    assert.equal(await day('2026-12-01 23:30+00'), '2026-12-02');
    assert.equal(await day('2026-12-01 23:30+00', UTC_SITE), '2026-12-01');
    assert.equal(await day('2026-03-28 22:59+00'), '2026-03-28');
    assert.equal(await day('2026-03-28 23:00+00'), '2026-03-29');
    assert.equal(await day('2026-10-24 21:59+00'), '2026-10-24');
    assert.equal(await day('2026-10-24 22:00+00'), '2026-10-25');
  } finally { await pg.close(); }
});

test('use_site_timezone switch is scoped to an RPC that sets TimeZone in its header', async () => {
  const pg = await db();
  try {
    await pg.exec(`
      SET TimeZone = 'Asia/Tokyo';
      CREATE FUNCTION public.t_rpc(p_site_id uuid, p_from date, p_to date)
      RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' SET "TimeZone" = 'UTC'
      AS $$
      DECLARE
        v_site_tz text := public.use_site_timezone(p_site_id);
      BEGIN
        RETURN jsonb_build_object(
          'tz', v_site_tz,
          'start', to_char(p_from::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
          'end', to_char((p_to + 1)::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
          'day', ('2026-10-24 22:30+00'::timestamptz)::date::text);
      END $$;`);
    const r = await one(pg, `SELECT public.t_rpc('${STO_SITE}', '2026-10-25', '2026-10-25')`);
    assert.deepEqual(r, { tz: 'Europe/Stockholm', start: '2026-10-24T22:00', end: '2026-10-25T23:00', day: '2026-10-25' });
    const u = await one(pg, `SELECT public.t_rpc('${UTC_SITE}', '2026-10-25', '2026-10-25')`);
    assert.deepEqual(u, { tz: 'UTC', start: '2026-10-25T00:00', end: '2026-10-26T00:00', day: '2026-10-24' });
    assert.equal(await one(pg, `SHOW TimeZone`), 'Asia/Tokyo', 'caller session zone is restored');
  } finally { await pg.close(); }
});

// Function names redefined by 20261231200013.
const RPCS = [...RPC_MIG.matchAll(/^CREATE OR REPLACE FUNCTION public\.([a-z_]+)\(/gm)].map((m) => m[1]);

test('every timezone-aware read RPC switches safely', () => {
  const generated = RPCS.filter((n) => n.startsWith('get_'));
  assert.ok(generated.length >= 28, `found ${generated.length}`);
  const bodies = RPC_MIG.split(/^-- (?=[a-z_]+: from )/m).slice(1).filter((b) => b.startsWith('get_'));
  assert.equal(bodies.length, generated.length);
  for (const b of bodies) {
    const name = b.match(/^get_[a-z_]+/)[0];
    const head = b.slice(0, b.search(/\bAS \$[a-z_]*\$/i));
    assert.match(head, /SET "TimeZone" = 'UTC'/, `${name}: header resets TimeZone at exit`);
    assert.match(b, /DECLARE\s+v_site_tz text := public\.use_site_timezone\(p_site_id\);/, `${name}: first initialiser`);
    assert.match(head, /p_site_id\s+uuid/, `${name}: has p_site_id`);
    assert.doesNotMatch(b.replace(/SET "TimeZone" = 'UTC'/, ''), /'UTC'/, `${name}: no hard-coded UTC day`);
  }
});

// Future-dated migrations that already existed when 20261231200013 was written. They sort before it, so
// 20261231200013 copies their latest bodies. Every other migration after main's latest at rebase time
// (20261230000001) is checked, including ones that sort before 20261231200013: that file would overwrite them.
const PRE_EXISTING_FUTURE = new Set([
  '20261205000001_banner_languages.sql', '20261206000001_uptime_snippet_version.sql',
  '20261206000002_conversion_alerts.sql', '20261206000003_measurement_health.sql',
  '20261207000001_jurisdiction_profile.sql', '20261207000002_jurisdiction_decisions.sql',
  '20261207000003_consent_banner_lang.sql', '20261207000004_aggregate_goal_countries.sql',
  '20261207000005_coverage_by_country.sql', '20261207000006_jurisdiction_hardening.sql',
  '20261208000001_jurisdiction_followups.sql', '20261208000002_jurisdiction_more_collectors.sql',
  '20261210000001_reported_channel.sql', '20261211000001_upload_status_skipped_gpc.sql',
  '20261212000001_ai_bot_citation_crawlers.sql', '20261212000002_jurisdiction_more_markets.sql',
  '20261213000001_drop_ai_citations.sql', '20261214000001_bot_catalog_match_order.sql',
  '20261214000002_ontology_sync.sql', '20261215000001_harden_anonymize_ip.sql',
  '20261216000001_sentrisk_proposals.sql', '20261217000001_hot_path_quick_wins.sql',
  '20261218000001_ai_referrals_aggregate.sql', '20261219000001_tracking_check_share_expiry.sql',
  '20261219000002_ontology_sync.sql',
]);

test('no later migration redefines a timezone-aware RPC without the switch', () => {
  const later = readdirSync(new URL(MIG, import.meta.url))
    .filter((f) => f.endsWith('.sql') && f > '20261230000001' && f !== '20261231200013_site_timezone_read_rpcs.sql'
      && !PRE_EXISTING_FUTURE.has(f));
  for (const f of later) {
    const sql = read(MIG + f);
    for (const name of RPCS) {
      const re = new RegExp(`FUNCTION\\s+public\\.${name}\\s*\\(`, 'i');
      if (!re.test(sql)) continue;
      if (new RegExp(`DROP FUNCTION[^;]*public\\.${name}\\s*\\(`, 'i').test(sql) && !/CREATE/i.test(sql.split(re)[1] ?? '')) continue;
      assert.match(sql, /use_site_timezone\(p_site_id\)|site_tz\(p_site_id\)/, `${f} redefines ${name}: keep the site timezone`);
    }
  }
});

test('read RPC migration loads; consent answers count by local day', async () => {
  const pg = await db();
  try {
    await pg.exec(`CREATE TABLE public.cookie_consents (site_id uuid, created_at timestamptz, geo_source text,
                     geo_country text, banner_lang text, consent_types jsonb);`);
    await assert.doesNotReject(pg.exec(RPC_MIG));
    // 22:30 UTC on 24 Oct is 00:30 on 25 Oct in Stockholm (still CEST, +2).
    await pg.exec(`INSERT INTO public.cookie_consents VALUES
      ('${STO_SITE}', '2026-10-24 22:30+00', 'ip', 'SE', 'sv', '{"analytics": true}'),
      ('${STO_SITE}', '2026-10-24 21:30+00', 'ip', 'SE', 'sv', '{"analytics": true}'),
      ('${UTC_SITE}', '2026-10-24 22:30+00', 'ip', 'SE', 'sv', '{"analytics": true}');`);
    const n = (site, day) => one(pg, `SELECT coalesce(sum(answers), 0)::int FROM public.consent_acceptance_by_country_lang('${site}', '${day}', '${day}')`);
    assert.equal(await n(STO_SITE, '2026-10-25'), 1);
    assert.equal(await n(STO_SITE, '2026-10-24'), 1);
    assert.equal(await n(UTC_SITE, '2026-10-24'), 1);
    assert.equal(await n(UTC_SITE, '2026-10-25'), 0);
  } finally { await pg.close(); }
});
