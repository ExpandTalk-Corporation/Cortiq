// Migration 20261231200043 and the functions around it: paid mediums, referral sources, GSC replace, alert email opt-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { PAID_MEDIUMS } from '../../src/lib/paidMediums.ts';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const SQL = read('supabase/migrations/20261231200043_counting_fixes.sql');
const SITE = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${OWNER}'::uuid $$;
    CREATE FUNCTION public.use_site_timezone(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'UTC' $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.tracking_sessions (id uuid DEFAULT gen_random_uuid(), site_id uuid, session_id text, started_at timestamptz,
      duration_seconds int, page_views int, device_type text, browser text, os text, referrer text, utm_campaign text, utm_source text, utm_medium text);
    CREATE FUNCTION public.session_matches_filters(public.tracking_sessions, text, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE public.conversion_events (site_id uuid, session_id uuid, event_value numeric);
    CREATE TABLE public.page_views (site_id uuid, session_id text, url text, title text, viewed_at timestamptz);
    CREATE TABLE public.cookie_consents (site_id uuid, consent_types jsonb, created_at timestamptz);
    CREATE TABLE public.weekly_report_settings (site_id uuid PRIMARY KEY, enabled boolean);
    CREATE TABLE public.gsc_data (id uuid DEFAULT gen_random_uuid(), site_id uuid NOT NULL, period_start date, period_end date, dimension text CHECK (dimension IN ('query','page')),
      value text NOT NULL, clicks int, impressions int, ctr numeric(6,4), position numeric(6,2), UNIQUE (site_id, period_start, period_end, dimension, value));
    INSERT INTO sites VALUES ('${SITE}', '${OWNER}');`);
  await db.exec(SQL);
  return db;
}

test('every paid medium counts, and the three lists are the same', async () => {
  const db = await setup();
  for (const m of [...PAID_MEDIUMS, 'email', 'organic']) {
    await db.query(`INSERT INTO tracking_sessions (site_id, started_at, utm_medium) VALUES ($1, '2026-12-01T12:00Z', $2)`, [SITE, m]);
  }
  const { rows } = await db.query(`SELECT get_paid_ads_summary($1, '2026-12-01', '2026-12-01') r`, [SITE]);
  assert.equal(rows[0].r.summary.totalSessions, PAID_MEDIUMS.length);
  const list = /\.in\('utm_medium', \[([^\]]+)\]/.exec(read('supabase/functions/paid-ads-analytics/index.ts'))[1];
  assert.deepEqual(list.match(/[a-z_-]+/g), [...PAID_MEDIUMS]);
});

test('a referral source is matched on the host, not on any part of the address', async () => {
  const db = await setup();
  const expected = { 'https://x.com/a': 'Twitter/X', 'https://t.co/b': 'Twitter/X', 'https://www.netflix.com/': 'Other', 'https://example.com/?q=google': 'Other',
    'https://www.google.se/': 'Google', 'android-app://com.google.android.gm/': 'Google', 'https://m.facebook.com/': 'Facebook', 'https://www.bing.com/search': 'Bing',
    'https://lnkd.in/x': 'LinkedIn', 'https://notgoogle.com/': 'Other', '': 'Direct' };
  const want = {};
  for (const [ref, source] of Object.entries(expected)) {
    want[source] = (want[source] ?? 0) + 1;
    await db.query(`INSERT INTO tracking_sessions (site_id, session_id, started_at, referrer) VALUES ($1, $2, '2026-12-01T12:00Z', $2)`, [SITE, ref]);
  }
  const { rows } = await db.query(`SELECT get_cookiefree_summary($1, '2026-12-01', '2026-12-01') r`, [SITE]);
  assert.deepEqual(rows[0].r.sources, want);
});

test('a failed Search Console sync keeps the rows that were there', async () => {
  const db = await setup();
  const replace = (rows) => db.query(`SELECT replace_gsc_data($1, '2026-12-01', '2026-12-31', $2::jsonb)`, [SITE, JSON.stringify(rows)]);
  const row = (value) => ({ dimension: 'query', value, clicks: 1, impressions: 2, ctr: 0.5, position: 3 });
  await replace([row('a'), row('b')]);
  await assert.rejects(replace([row('c'), row('c')]));
  const values = async () => (await db.query('SELECT value FROM gsc_data ORDER BY 1')).rows.map((r) => r.value);
  assert.deepEqual(await values(), ['a', 'b']);
  await replace([row('c')]);
  assert.deepEqual(await values(), ['c']);
});

test('alert emails are off until the owner turns them on', async () => {
  const db = await setup();
  await db.query('INSERT INTO weekly_report_settings (site_id, enabled) VALUES ($1, true)', [SITE]);
  assert.equal((await db.query('SELECT alert_emails FROM weekly_report_settings')).rows[0].alert_emails, false);
  for (const fn of ['site-uptime', 'pipeline-freshness']) assert.match(read(`supabase/functions/${fn}/index.ts`), /sitesWithAlertEmails\(supabase, \[\.\.\.bySite\.keys\(\)\]\)/);
});

function hubspotSource() { return read('supabase/functions/hubspot-lead-webhook/index.ts'); }
test('a lead or an edge hit that could not be stored is an error, never ok', () => {
  assert.match(hubspotSource(), /if \(matchError\) throw matchError;/);
  assert.match(hubspotSource(), /if \(updateError\) throw updateError;/);
  assert.match(read('supabase/functions/cloudflare-ingest/index.ts'), /if \(trafficError\) throw trafficError;/);
});

test('behavioral analysis: no second open incident for the same place, and a failed read is an error', async () => {
  const run = async ({ open = [], fail = false } = {}) => {
    const db = mockDatabase((op) => {
      if (op.table === 'behavioral_alerts') return { data: [{ id: 'r1', site_id: SITE, alert_type: 'high_bounce_rate', alert_name: 'Bounce', threshold_config: {}, severity: 'high' }], error: null };
      if (op.table === 'tracking_sessions') return fail ? { data: null, error: { message: 'timeout' } } : { data: Array.from({ length: 12 }, () => ({ page_views: 1, duration_seconds: 1 })), error: null };
      if (op.table === 'behavioral_incidents' && op.type === 'select') return { data: open, error: null };
      if (op.table === 'sites') return { data: { id: SITE, user_id: OWNER }, error: null };
      return { data: null, error: null };
    }, async () => ({ data: true, error: null }));
    db.client.auth = { getUser: async () => ({ data: { user: { id: OWNER } }, error: null }) };
    const handler = loadEdge('behavioral-analysis', db.client, { env: {} });
    const res = await handler(new Request('https://fn.test/x', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ siteId: SITE }) }));
    return { status: res.status, body: await res.json(), inserts: db.calls.filter((c) => c.table === 'behavioral_incidents' && c.type === 'insert').length };
  };
  assert.equal((await run()).inserts, 1);
  const again = await run({ open: [{ id: 'i1' }] });
  assert.deepEqual([again.inserts, again.body.results.incidentsCreated], [0, 0]);
  const failed = await run({ fail: true });
  assert.equal(failed.status, 500);
  assert.match(failed.body.error, /Database error/);
});
