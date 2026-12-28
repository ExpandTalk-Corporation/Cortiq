// 20261224000003: mcp_tool_calls audit table + owner-checked get_mcp_recent_calls RPC + mcp_retention().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const A = '00000000-0000-4000-a000-00000000000a', B = '00000000-0000-4000-a000-00000000000b';
const SA = '00000000-0000-4000-b000-0000000000a1', SB = '00000000-0000-4000-b000-0000000000b1';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.api_keys (id uuid PRIMARY KEY, key_prefix text);
    CREATE TABLE public.mcp_rate_buckets (api_key_id uuid, window_start timestamptz, used int);
    INSERT INTO public.sites VALUES ('${SA}', '${A}'), ('${SB}', '${B}');
    INSERT INTO public.api_keys VALUES ('00000000-0000-4000-c000-000000000001', 'ctq_test_A1');`);
  const m = read('../../supabase/migrations/20261224000003_mcp_tool_calls.sql');
  await db.exec(m); await db.exec(m);
  await db.exec(`
    INSERT INTO public.mcp_tool_calls (api_key_id, site_id, tool, permission, outcome, cost_units, duration_ms, rows_returned, bytes_returned)
    VALUES ('00000000-0000-4000-c000-000000000001', '${SA}', 'cortiq_top_pages', 'analytics:read', 'ok', 1, 12, 3, 200),
           (NULL, '${SB}', 'cortiq_top_pages', 'analytics:read', 'ok', 1, 9, 1, 50);`);
  return db;
}
const asUser = async (db, uid, q) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await db.query(q); } finally { await db.exec('RESET ROLE'); }
};

test('owner reads own site calls with key prefix; not another owner\'s', async () => {
  const db = await setup();
  const own = await asUser(db, A, `SELECT tool, outcome, key_prefix FROM public.get_mcp_recent_calls('${SA}', 10)`);
  assert.deepEqual(own.rows, [{ tool: 'cortiq_top_pages', outcome: 'ok', key_prefix: 'ctq_test_A1' }]);
  await assert.rejects(asUser(db, A, `SELECT * FROM public.get_mcp_recent_calls('${SB}', 10)`), /not allowed/);
});

test('authenticated cannot read the table directly; anon cannot call the RPC', async () => {
  const db = await setup();
  await assert.rejects(asUser(db, A, `SELECT * FROM public.mcp_tool_calls`), /permission denied/);
  const { rows } = await db.query(`
    SELECT r, has_function_privilege(r, 'public.get_mcp_recent_calls(uuid,integer)', 'execute') AS rpc,
              has_function_privilege(r, 'public.mcp_retention()', 'execute') AS ret,
              has_table_privilege(r, 'public.mcp_tool_calls', 'select') AS tbl
    FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
  assert.deepEqual(rows, [
    { r: 'anon', rpc: false, ret: false, tbl: false },
    { r: 'authenticated', rpc: true, ret: false, tbl: false },
    { r: 'ext_app_reader', rpc: false, ret: false, tbl: false },
    { r: 'service_role', rpc: false, ret: true, tbl: true },
  ]);
});

test('CHECKs reject unknown outcome and odd tool names', async () => {
  const db = await setup();
  await assert.rejects(db.exec(`INSERT INTO public.mcp_tool_calls (site_id, tool, outcome) VALUES ('${SA}', 'cortiq_x', 'maybe')`));
  await assert.rejects(db.exec(`INSERT INTO public.mcp_tool_calls (site_id, tool, outcome) VALUES ('${SA}', 'DROP TABLE', 'ok')`));
});

test('retention deletes audit rows past 400 days and buckets past 2 hours; returns the total deleted', async () => {
  const db = await setup();
  // Audit: age SB's row past 400 days; SA's row stays recent.
  await db.exec(`UPDATE public.mcp_tool_calls SET created_at = now() - interval '401 days' WHERE site_id = '${SB}'`);
  // Rate buckets: one stale window (> 2h) and one current window.
  await db.exec(`
    INSERT INTO public.mcp_rate_buckets (api_key_id, window_start, used) VALUES
      ('00000000-0000-4000-c000-000000000001', now() - interval '3 hours', 5),
      ('00000000-0000-4000-c000-000000000001', date_trunc('hour', now(), 'UTC'), 2)`);

  const { rows } = await db.query(`SELECT public.mcp_retention() AS n`);
  assert.equal(rows[0].n, 2, 'one stale audit row + one stale bucket deleted');

  const auditRows = (await db.query(`SELECT site_id FROM public.mcp_tool_calls`)).rows;
  assert.deepEqual(auditRows, [{ site_id: SA }], 'only the recent (SA) audit row is kept');

  const buckets = (await db.query(`SELECT used FROM public.mcp_rate_buckets`)).rows;
  assert.deepEqual(buckets, [{ used: 2 }], 'only the current-hour bucket is kept');
});

// M1 (final-fixes.md): the audit trail is append-only for the API role; mcp_retention() (SECURITY DEFINER) deletes.
test('service_role has exactly SELECT + INSERT on mcp_tool_calls (no DELETE/UPDATE/TRUNCATE)', async () => {
  const db = await setup();
  const { rows } = await db.query(`
    SELECT p, has_table_privilege('service_role', 'public.mcp_tool_calls', p) AS has
    FROM unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p`);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.p, r.has])),
    { SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false });
});

// M2 (20261229000001): one rate_limited row per key and UTC hour, written the way recordToolCall's upsert does it
// (INSERT … ON CONFLICT (api_key_id, rate_window) DO NOTHING) with service_role's INSERT-only grant.
test('rate_limited rows are kept once per key and hour; other outcomes are never deduplicated', async () => {
  const db = await setup();
  const once = read('../../supabase/migrations/20261229000001_mcp_rate_limited_once.sql');
  await db.exec(once); await db.exec(once);
  await db.exec('ALTER ROLE service_role BYPASSRLS');          // as on Supabase
  const K = '00000000-0000-4000-c000-000000000001';
  const write = (outcome, extra = '') => db.exec(`SET ROLE service_role;
    INSERT INTO public.mcp_tool_calls (api_key_id, site_id, tool, permission, outcome, cost_units${extra ? ', rate_window' : ''})
    VALUES ('${K}', '${SA}', 'cortiq_top_pages', 'analytics:read', '${outcome}', 1${extra})
    ON CONFLICT (api_key_id, rate_window) DO NOTHING; RESET ROLE;`);
  for (let i = 0; i < 3; i++) await write('rate_limited');
  await write('rate_limited', `, '2000-01-01T00:00:00Z'`);   // a caller-sent window is overwritten
  for (let i = 0; i < 3; i++) await write('denied_site');
  const { rows } = await db.query(`SELECT outcome, count(*)::int AS n, count(rate_window)::int AS w,
      bool_and(rate_window IS NULL OR rate_window = date_trunc('hour', now(), 'UTC')) AS hour
    FROM public.mcp_tool_calls WHERE api_key_id = '${K}' AND outcome <> 'ok' GROUP BY outcome ORDER BY outcome`);
  assert.deepEqual(rows, [
    { outcome: 'denied_site', n: 3, w: 0, hour: true },
    { outcome: 'rate_limited', n: 1, w: 1, hour: true },
  ]);
  const { rows: [fn] } = await db.query(`SELECT has_function_privilege('anon', 'public.mcp_tool_calls_rate_window()', 'execute') AS anon`);
  assert.equal(fn.anon, false);
});
