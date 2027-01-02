// tests/foundation/visitor-erasure.test.mjs
// erase_visitor() (migration 20261231200006) must reach every table that holds visitor-level data,
// only for the caller's own site, and log counts without identifiers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const MIGRATIONS = new URL('../../supabase/migrations/', import.meta.url);
// The audit table comes from the first migration; ERASE is the latest definition of the function.
const ERASE_BASE = readFileSync(new URL('20261231200006_erase_visitor.sql', MIGRATIONS), 'utf8');
const ERASE_FILE = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
  .filter((f) => /CREATE OR REPLACE FUNCTION public\.erase_visitor\(/.test(readFileSync(new URL(f, MIGRATIONS), 'utf8'))).at(-1);
// Only the function and its grants: a migration may hold other changes that need other tables.
const ERASE = readFileSync(new URL(ERASE_FILE, MIGRATIONS), 'utf8')
  .match(/CREATE OR REPLACE FUNCTION public\.erase_visitor\([\s\S]*?GRANT EXECUTE ON FUNCTION public\.erase_visitor[^;]*;/)[0];

// Columns that identify one visitor (or one of its sessions).
const KEY_COLUMN = /^(visitor_id|session_id|session_ids|visitor_hash|hashed_email|visitor_fingerprint|\w+_session_id)$/;

// Tables/columns with a key column that erase_visitor deliberately does not touch.
const EXEMPT = {
  aggregate_visitors: 'visitor_hash is salted per site and site-local day and the salt plus the rows are deleted when that day ends (aggregate_retention); no session id links to it',
  'unified_visitors.visitor_fingerprint': 'the row is deleted through its id and first_session_id; the fingerprint is a server-side hash the owner cannot be given',
};

// Final column set per public table after all migrations (CREATE TABLE, ADD/DROP COLUMN, RENAME, DROP TABLE).
function schemaFromMigrations() {
  const tables = new Map();
  const name = (n) => n.replace(/"/g, '').replace(/^public\./i, '').toLowerCase();
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = readFileSync(new URL(f, MIGRATIONS), 'utf8').replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([\w."]+)\s*\(([\s\S]*?)\n\s*\)\s*(?:;|partition|inherits|with)/gi)) {
      const t = name(m[1]);
      if (t.includes('.')) continue;
      const cols = tables.get(t) ?? new Set();
      for (const line of m[2].split('\n')) {
        const c = line.trim().match(/^"?(\w+)"?\s+\w/);
        if (c && !/^(constraint|primary|unique|foreign|check|exclude)$/i.test(c[1])) cols.add(c[1].toLowerCase());
      }
      tables.set(t, cols);
    }
    for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."]+)\s+([\s\S]*?);/gi)) {
      const t = name(m[1]);
      if (!tables.has(t)) continue;
      for (const a of m[2].matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?"?(\w+)"?/gi)) tables.get(t).add(a[1].toLowerCase());
      for (const a of m[2].matchAll(/drop\s+column\s+(?:if\s+exists\s+)?"?(\w+)"?/gi)) tables.get(t).delete(a[1].toLowerCase());
      const r = m[2].match(/^rename\s+to\s+"?(\w+)"?/i);
      if (r) { tables.set(r[1].toLowerCase(), tables.get(t)); tables.delete(t); }
    }
    for (const m of sql.matchAll(/drop\s+table\s+(?:if\s+exists\s+)?([\w.",\s]+?)(?:\s+cascade)?\s*;/gi)) {
      for (const t of m[1].split(',')) tables.delete(name(t.trim()));
    }
  }
  return tables;
}

const TARGETS = [...ERASE.matchAll(/ARRAY\['(\w+)',\s*'(\w+)',\s*'(\w+)',\s*'(\w+)'\]/g)]
  .map(([, table, column, kind, scope]) => ({ table, column, kind, scope }));

test('every table with a visitor key column is erased or exempted with a reason', () => {
  const schema = schemaFromMigrations();
  const covered = new Set(TARGETS.map((t) => `${t.table}.${t.column}`));
  const missing = [];
  for (const [table, cols] of schema) {
    if (EXEMPT[table]) continue;
    for (const col of cols) {
      if (!KEY_COLUMN.test(col) || covered.has(`${table}.${col}`) || EXEMPT[`${table}.${col}`]) continue;
      missing.push(`${table}.${col}`);
    }
  }
  assert.deepEqual(missing, [], `add these to ERASURE_TARGETS in a new erase_visitor migration, or to EXEMPT with a reason: ${missing.join(', ')}`);
  // The scan really finds the known visitor tables (guards against a parser that finds nothing).
  for (const t of ['tracking_sessions', 'cookie_consents', 'conversion_events', 'session_recordings', 'unified_visitors']) {
    assert.ok(schema.has(t), `${t} not found by the migration scan`);
  }
});

test('every erase target exists in the schema (no stale names)', () => {
  const schema = schemaFromMigrations();
  for (const { table, column } of TARGETS) {
    assert.ok(schema.get(table)?.has(column) || column === 'id', `${table}.${column} is not a column`);
  }
});

test('erase_visitor is SECURITY DEFINER, pins search_path, checks the owner and is not executable by anon', () => {
  assert.match(ERASE, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(ERASE, /FROM public\.sites WHERE id = p_site_id AND user_id = v_uid/);
  assert.match(ERASE, /REVOKE ALL ON FUNCTION public\.erase_visitor\(uuid, text\[\], uuid, text\) FROM PUBLIC, anon;/);
  assert.doesNotMatch(ERASE, /GRANT EXECUTE ON FUNCTION public\.erase_visitor[^;]*\banon\b/);
});

// ── Behaviour on PGlite with a schema built from the targets ──────────────────────────────────
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const S1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const S2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const T_A = 'cccccccc-0000-4000-8000-00000000000a';   // tracking_sessions.id of visitor A
const T_B = 'cccccccc-0000-4000-8000-00000000000b';
const V_A = 'dddddddd-0000-4000-8000-00000000000a';   // unified_visitors.id of visitor A
const C_A = 'eeeeeeee-0000-4000-8000-00000000000a';   // conversion of visitor A (email only)
const EMAIL_A = 'a'.repeat(64);

function targetSchema() {
  const cols = new Map();
  for (const { table, column, kind } of TARGETS) {
    if (!cols.has(table)) cols.set(table, new Map());
    if (column === 'id') continue;
    const type = kind === 'session_array' ? 'text[]' : kind === 'visitor'
      || column === 'human_session_id' || column === 'ai_agent_session_id' ? 'uuid' : 'text';
    cols.get(table).set(column, type);
  }
  return [...cols].map(([t, c]) => `CREATE TABLE public.${t} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    site_id uuid, company_id uuid, cohort_id uuid, segment_id uuid${[...c].map(([n, ty]) => `, ${n} ${ty}`).join('')});`).join('\n');
}

const BASE = `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
  CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
  CREATE TABLE public.cohorts (id uuid PRIMARY KEY, site_id uuid);
  CREATE TABLE public.segments (id uuid PRIMARY KEY, site_id uuid);
  INSERT INTO public.sites VALUES ('${S1}', '${U1}'), ('${S2}', '${U2}');
  INSERT INTO public.cohorts VALUES ('${S1}', '${S1}'), ('${S2}', '${S2}');
  INSERT INTO public.segments VALUES ('${S1}', '${S1}');`;

// Visitor A and B on site 1; a namesake of A's session id on site 2.
const SEED = `
  INSERT INTO public.tracking_sessions (id, site_id, session_id) VALUES ('${T_A}', '${S1}', 'sA'), ('${T_B}', '${S1}', 'sB'),
    (gen_random_uuid(), '${S2}', 'sA');
  INSERT INTO public.page_views (site_id, session_id) VALUES ('${S1}', '${T_A}'), ('${S1}', '${T_B}'), ('${S2}', 'sA');
  INSERT INTO public.user_interactions (session_id) VALUES ('${T_A}'), ('${T_B}');
  INSERT INTO public.cookie_consents (site_id, session_id) VALUES ('${S1}', 'sA'), ('${S1}', 'sB'), ('${S2}', 'sA');
  INSERT INTO public.session_recordings (site_id, session_id, visitor_hash) VALUES ('${S1}', 'sA', 'hA'), ('${S1}', 'sB', 'hB');
  INSERT INTO public.scroll_depth (site_id, session_id, visitor_hash) VALUES ('${S1}', 'sA-later', 'hA'), ('${S1}', 'sB', 'hB');
  INSERT INTO public.web_vitals (site_id, session_id) VALUES ('${S1}', 'sA-later'), ('${S1}', 'sB');
  INSERT INTO public.cohort_members (cohort_id, visitor_hash) VALUES ('${S1}', 'hA'), ('${S1}', 'hB'), ('${S2}', 'hA');
  INSERT INTO public.unified_visitors (id, site_id, first_session_id) VALUES ('${V_A}', '${S1}', 'sA'), (gen_random_uuid(), '${S1}', 'sB');
  INSERT INTO public.visitor_events (site_id, visitor_id, session_id) VALUES ('${S1}', '${V_A}', 'sA');
  INSERT INTO public.conversion_events (id, site_id, session_id, hashed_email) VALUES ('${C_A}', '${S1}', 'sA-crm', '${EMAIL_A}'),
    (gen_random_uuid(), '${S1}', 'sB', '${'b'.repeat(64)}');
  INSERT INTO public.conversion_reported_channel (conversion_id) VALUES ('${C_A}');
  INSERT INTO public.user_identities (site_id, session_ids) VALUES ('${S1}', ARRAY['sX', 'sA']), ('${S1}', ARRAY['sB']);
  INSERT INTO public.agent_spans (company_id, web_session_id) VALUES ('${S1}', 'sA'), ('${S2}', 'sA');`;

async function withDb(fn) {
  const pg = new PGlite();
  try {
    await pg.exec(BASE);
    await pg.exec(targetSchema());
    // Not an erasure target: the self-reported category goes with its conversion (as in its migration).
    await pg.exec(`CREATE TABLE public.conversion_reported_channel (
      conversion_id uuid PRIMARY KEY REFERENCES public.conversion_events(id) ON DELETE CASCADE);`);
    await pg.exec(ERASE_BASE);
    if (ERASE !== ERASE_BASE) await pg.exec(ERASE);
    await pg.exec(SEED);
    await fn(pg);
  } finally { await pg.close(); }
}

const as = (pg, uid) => pg.exec(`SET test.uid = '${uid ?? ''}'`);
const erase = async (pg, { sessions = null, visitor = null, email = null }) =>
  (await pg.query(`SELECT public.erase_visitor($1, $2, $3, $4) r`, [S1, sessions, visitor, email])).rows[0].r;
const count = async (pg, sql) => Number((await pg.query(`SELECT count(*)::int n FROM ${sql}`)).rows[0].n);

test('erasing by session id + hashed email removes every row of visitor A and nothing else', async () => {
  await withDb(async (pg) => {
    await as(pg, U1);
    const r = await erase(pg, { sessions: ['sA'], email: EMAIL_A.toUpperCase() });
    assert.equal(await count(pg, `public.tracking_sessions WHERE site_id = '${S1}'`), 1);
    assert.equal(await count(pg, `public.page_views WHERE site_id = '${S1}'`), 1);
    assert.equal(await count(pg, `public.user_interactions`), 1);
    assert.equal(await count(pg, `public.cookie_consents WHERE site_id = '${S1}'`), 1);
    assert.equal(await count(pg, `public.session_recordings`), 1);
    assert.equal(await count(pg, `public.scroll_depth`), 1, 'later session found through the visitor hash');
    assert.equal(await count(pg, `public.web_vitals`), 1, 'rows of the later session are erased too');
    assert.equal(await count(pg, `public.cohort_members WHERE cohort_id = '${S1}'`), 1);
    assert.equal(await count(pg, `public.unified_visitors`), 1);
    assert.equal(await count(pg, `public.visitor_events`), 0);
    assert.equal(await count(pg, `public.conversion_events`), 1);
    assert.equal(await count(pg, `public.conversion_reported_channel`), 0, 'cascades from conversion_events');
    assert.equal(await count(pg, `public.user_identities`), 1);
    assert.equal(await count(pg, `public.agent_spans`), 1);
    // Site 2 rows with the same session id or hash are untouched.
    assert.equal(await count(pg, `public.tracking_sessions WHERE site_id = '${S2}'`), 1);
    assert.equal(await count(pg, `public.cookie_consents WHERE site_id = '${S2}'`), 1);
    assert.equal(await count(pg, `public.page_views WHERE site_id = '${S2}'`), 1);
    assert.equal(await count(pg, `public.cohort_members WHERE cohort_id = '${S2}'`), 1);
    assert.equal(await count(pg, `public.agent_spans WHERE company_id = '${S2}'`), 1);
    assert.equal(r.total_rows, 13);
  });
});

test('erasing by unified visitor id finds the visitor sessions', async () => {
  await withDb(async (pg) => {
    await as(pg, U1);
    await erase(pg, { visitor: V_A });
    assert.equal(await count(pg, `public.cookie_consents WHERE site_id = '${S1}' AND session_id = 'sA'`), 0);
    assert.equal(await count(pg, `public.page_views WHERE session_id = '${T_A}'`), 0);
    assert.equal(await count(pg, `public.unified_visitors WHERE id = '${V_A}'`), 0);
    assert.equal(await count(pg, `public.cookie_consents WHERE session_id = 'sB'`), 1);
  });
});

test('audit row holds kinds and counts, never identifiers', async () => {
  await withDb(async (pg) => {
    await as(pg, U1);
    await erase(pg, { sessions: ['sA'], email: EMAIL_A });
    const rows = (await pg.query(`SELECT * FROM public.visitor_erasures`)).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].identifier_kinds, ['session_id', 'hashed_email']);
    assert.equal(rows[0].erased_by, U1);
    const text = JSON.stringify(rows[0]);
    for (const id of ['sA', 'hA', EMAIL_A, T_A, V_A, C_A]) assert.ok(!text.includes(id), `audit row contains ${id}`);
  });
});

test('another account, no account and empty input are refused; nothing is deleted', async () => {
  await withDb(async (pg) => {
    await as(pg, U2);
    await assert.rejects(erase(pg, { sessions: ['sA'] }), /not owned/);
    await as(pg, null);
    await assert.rejects(erase(pg, { sessions: ['sA'] }), /not authenticated/);
    await as(pg, U1);
    await assert.rejects(erase(pg, { sessions: ['  '] }), /at least one/);
    await assert.rejects(erase(pg, { email: 'someone@example.com' }), /SHA-256/);
    assert.equal(await count(pg, `public.cookie_consents`), 3);
    assert.equal(await count(pg, `public.visitor_erasures`), 0);
  });
});

test('anon cannot execute erase_visitor; authenticated can', async () => {
  await withDb(async (pg) => {
    const priv = async (role) => (await pg.query(
      `SELECT has_function_privilege($1, 'public.erase_visitor(uuid, text[], uuid, text)', 'EXECUTE') p`, [role])).rows[0].p;
    assert.equal(await priv('anon'), false);
    assert.equal(await priv('authenticated'), true);
  });
});
