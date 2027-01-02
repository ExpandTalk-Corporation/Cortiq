// Migration 20270102000001: a new account can measure, consent rows cannot be written from outside, the export
// reads every row, and the choice from another consent tool is stored without loosening a refusal.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { buildSiteExport, EXPORT_TABLES } from '../../src/lib/siteExport.ts';
import { fetchConsentBreakdown } from '../../src/lib/consentAcceptance.ts';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const MIGRATION = read('supabase/migrations/20270102000001_owner_company_consent_export.sql');
const OLD = '00000000-0000-4000-8000-00000000000a', NEW = '00000000-0000-4000-8000-00000000000b';
const SITE = '10000000-0000-4000-8000-000000000001', OTHER = '10000000-0000-4000-8000-000000000002';

let db;
before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    CREATE TABLE companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean DEFAULT true);
    CREATE TABLE sites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, site_name text NOT NULL, created_at timestamptz DEFAULT now());
    CREATE TABLE gdpr_settings (site_id uuid, data_retention_days int);
    CREATE TABLE cookie_consents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text, consent_given boolean);
    CREATE TABLE consent_validations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text);
    CREATE TABLE tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid);
    CREATE TABLE user_interactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid);
    CREATE TABLE tracking_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, event text);
    CREATE TABLE session_events (id bigint GENERATED ALWAYS AS IDENTITY, site_id uuid, name text);
    ALTER TABLE cookie_consents ENABLE ROW LEVEL SECURITY; ALTER TABLE consent_validations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE tracking_events ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Anyone can create cookie consents" ON cookie_consents FOR INSERT WITH CHECK (true);
    CREATE POLICY "Anyone can create consent validations" ON consent_validations FOR INSERT WITH CHECK (true);
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    INSERT INTO sites (id, user_id, site_name) VALUES ('${SITE}', '${OLD}', 'Old shop');
  `);
  await db.exec(MIGRATION);
});

async function as(role, uid, sql, params) {
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [uid ?? '']);
  await db.exec(`SET ROLE ${role}`);
  try { return (await db.query(sql, params)).rows; } finally { await db.exec('RESET ROLE'); }
}

test('an owner without a companies row gets one, and a new site creates it', async () => {
  assert.equal((await db.query('SELECT name FROM companies WHERE id = $1', [OLD])).rows[0].name, 'Old shop');
  await as('authenticated', NEW, `INSERT INTO sites (id, user_id, site_name) VALUES ('${OTHER}', '${NEW}', 'New shop')`);
  await as('authenticated', NEW, `INSERT INTO sites (user_id, site_name) VALUES ('${NEW}', 'Second shop')`);
  const { rows } = await db.query('SELECT name, is_active FROM companies WHERE id = $1', [NEW]);
  assert.deepEqual(rows, [{ name: 'New shop', is_active: true }]);
});

test('consent rows are written by the server only', async () => {
  for (const role of ['anon', 'authenticated']) for (const t of ['cookie_consents', 'consent_validations', 'session_consent_signals']) {
    const extra = t === 'session_consent_signals' ? [', analytics, marketing, source', ", true, true, 'cookiebot'"] : ['', ''];
    await assert.rejects(as(role, OLD, `INSERT INTO ${t} (site_id, session_id${extra[0]}) VALUES ('${SITE}', 'x'${extra[1]})`), /permission denied/, `${role} ${t}`);
  }
  await as('service_role', null, `INSERT INTO cookie_consents (site_id, session_id, consent_given) VALUES ('${SITE}', 'banner-yes', true)`);
  await assert.rejects(as('authenticated', OLD, `SELECT record_session_consent_signal('${SITE}', 's', true, true, 'cookiebot', false)`), /permission denied/);
});

const signal = (session, a, m, { gpc = false, update = false } = {}) => as('service_role', null,
  `SELECT record_session_consent_signal('${SITE}', $1, $2, $3, 'cookiebot', $4, $5)`, [session, a, m, gpc, update]);
const stored = async (session) => (await db.query('SELECT analytics, marketing, gpc_signal FROM session_consent_signals WHERE session_id = $1', [session])).rows[0];

test('a reported choice: grant, withdrawal, sticky GPC, and no row for a refusal alone', async () => {
  await signal('a', true, true);
  assert.deepEqual(await stored('a'), { analytics: true, marketing: true, gpc_signal: false });
  await signal('a', true, true, { gpc: true });
  await signal('a', true, true);
  assert.deepEqual(await stored('a'), { analytics: true, marketing: false, gpc_signal: true });
  await signal('a', false, false, { update: true });
  assert.equal((await stored('a')).analytics, false);
  await signal('b', false, false);
  await signal('b', true, true, { update: true });
  assert.equal(await stored('b'), undefined);
  await signal('banner-yes', false, false, { update: true });
  assert.equal((await stored('banner-yes')).analytics, false, 'a refusal reaches a visit that the banner had granted');
});

test('expiry runs from the latest change, and expired rows are deleted', async () => {
  await signal('exp', true, false);
  await db.exec(`UPDATE session_consent_signals SET expires_at = now() + interval '1 day' WHERE session_id = 'exp'`);
  const days = async () => Number((await db.query(`SELECT round(extract(epoch FROM expires_at - now()) / 86400) AS d FROM session_consent_signals WHERE session_id = 'exp'`)).rows[0].d);
  await signal('exp', true, false);
  assert.equal(await days(), 1);
  await signal('exp', true, true);
  assert.equal(await days(), 90);
  await db.exec(`UPDATE session_consent_signals SET expires_at = now() - interval '1 day' WHERE session_id = 'exp'; SELECT session_consent_signal_retention()`);
  assert.equal(await stored('exp'), undefined);
});

const client = (uid) => ({
  rpc: async (fn, a) => {
    try {
      const [row] = await as('authenticated', uid, `SELECT ${fn}($1, $2, $3, $4) AS d`, [a.p_site_id, a.p_table, a.p_after, a.p_limit]);
      return { data: row.d, error: null };
    } catch (error) { return { data: null, error }; }
  },
});

test('the export has every row of the site and no other site', async () => {
  await db.exec(`
    INSERT INTO tracking_events (site_id, event) SELECT '${SITE}', 'e' || i FROM generate_series(1, 2345) i;
    INSERT INTO tracking_events (site_id, event) SELECT '${OTHER}', 'other' FROM generate_series(1, 7);
    INSERT INTO session_events (site_id, name) SELECT '${SITE}', 'n' FROM generate_series(1, 1000);
    WITH s AS (INSERT INTO tracking_sessions (site_id) VALUES ('${SITE}'), ('${OTHER}') RETURNING id) INSERT INTO user_interactions (session_id) SELECT id FROM s;
  `);
  const out = await buildSiteExport(client(OLD), SITE);
  const file = JSON.parse(out.parts.join(''));
  assert.equal(file.data.tracking_events.length, 2345);
  assert.equal(new Set(file.data.tracking_events.map((r) => r.id)).size, 2345);
  assert.equal(file.data.session_events.length, 1000);
  assert.equal(file.data.user_interactions.length, 1);
  assert.doesNotMatch(out.parts.join(''), /"other"/);
  assert.deepEqual(file.row_counts, out.counts);
  assert.deepEqual(Object.keys(file.data), [...EXPORT_TABLES]);
});

test('the export refuses another owner, an unlisted table and a failed read', async () => {
  await assert.rejects(buildSiteExport(client(NEW), SITE), /not owned/);
  await assert.rejects(as('authenticated', OLD, `SELECT export_site_rows('${SITE}', 'companies')`), /not part of the export/);
  await assert.rejects(as('anon', null, `SELECT export_site_rows('${SITE}', 'page_views')`), /permission denied/);
});

test('the export lists match, and every erasable table is exported', () => {
  const sql = MIGRATION.slice(MIGRATION.indexOf('EXPORT_TABLES'), MIGRATION.indexOf('table is not part'));
  assert.deepEqual([...sql.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]), [...EXPORT_TABLES]);
  const erased = [...MIGRATION.matchAll(/ARRAY\['([a-z_]+)',\s*'[a-z_]+',\s+'[a-z_]+',\s+'[a-z_]+'\]/g)].map((m) => m[1]);
  assert.ok(erased.includes('session_consent_signals'));
  // No site_id of their own, and filled from rows that are exported.
  const exempt = new Set(['cohort_members', 'segment_members', 'agent_spans']);
  assert.deepEqual([...new Set(erased)].filter((t) => !exempt.has(t) && !EXPORT_TABLES.includes(t)), []);
});

test('consent figures count every answer and fail loudly', async () => {
  const q = (n, error = null) => { const o = { eq: () => o, contains: () => ({ ...o, count: n.all, error }), or: () => ({ count: n.any, error }), count: n.total, error }; return o; };
  const c = (n, error) => ({ from: () => ({ select: () => q(n, error) }) });
  assert.deepEqual(await fetchConsentBreakdown(c({ total: 5382, all: 3000, any: 4000 }), SITE), { total: 5382, acceptedAll: 3000, rejectedAll: 1382, partial: 1000 });
  await assert.rejects(fetchConsentBreakdown(c({ total: 1, all: 1, any: 1 }, new Error('offline')), SITE), /offline/);
});

test('code selects only columns that sites has', () => {
  const types = read('src/integrations/supabase/types.ts');
  const at = types.indexOf('\n      sites: {');
  const row = types.slice(types.indexOf('Row: {', at), types.indexOf('Insert: {', at));
  const columns = new Set([...row.matchAll(/^\s+([a-z_0-9]+):/gm)].map((m) => m[1]));
  assert.ok(columns.has('domain') && !columns.has('url'));
  const walk = (dir) => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${dir}${e.name}/`) : /\.tsx?$/.test(e.name) ? [`${dir}${e.name}`] : []);
  const wrong = [];
  for (const file of [...walk('supabase/functions/'), ...walk('src/')]) {
    for (const m of read(file).matchAll(/\.from\(['"]sites['"]\)(?:\s|\/\/[^\n]*\n)*\.select\(\s*(['"])([^'"$]+)\1/g)) {
      for (const part of m[2].replace(/\w+(?:!\w+)?\([^)]*\)/g, '').split(',')) {
        const column = part.trim().split(':').pop().split('::')[0].trim();
        if (column && column !== '*' && !columns.has(column)) wrong.push(`${file}: ${column}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('the form guide never claims a saved setting or a connection that does not exist', () => {
  const ui = read('src/components/dashboard/SystemSpecificConfig.tsx') + read('src/lib/formSystemGuides.ts') + read('src/components/dashboard/tabs/FormAnalyticsTab.tsx');
  assert.doesNotMatch(ui, /configured successfully|Configuration saved|your-site\.com|type: 'password'/);
  assert.match(read('src/lib/formSystemGuides.ts'), /salesforce: \{ name: 'Salesforce', noConnection: true/);
  assert.doesNotMatch(read('src/components/dashboard/tabs/ExternalIntegrationsTab.tsx'), /salesforce_pardot_enabled|oracle_eloqua_enabled/);
});
