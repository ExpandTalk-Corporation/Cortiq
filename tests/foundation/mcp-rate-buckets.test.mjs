import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const KEY = '00000000-0000-4000-c000-000000000001';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE TABLE public.api_keys (id uuid PRIMARY KEY);
    INSERT INTO public.api_keys VALUES ('${KEY}');`);
  const m = read('../../supabase/migrations/20261224000002_mcp_rate_buckets.sql');
  await db.exec(m); await db.exec(m);
  return db;
}
const consume = async (db, cost, limit) =>
  (await db.query(`SELECT public.consume_rate_limit('${KEY}', ${cost}, ${limit}) AS ok`)).rows[0].ok;

test('charges cost until the limit; denied calls are not charged', async () => {
  const db = await setup();
  assert.equal(await consume(db, 2, 5), true);
  assert.equal(await consume(db, 3, 5), true);
  assert.equal(await consume(db, 1, 5), false);
  assert.equal((await db.query(`SELECT used FROM public.mcp_rate_buckets`)).rows[0].used, 5);
  assert.equal(await consume(db, 6, 5), false, 'first call larger than the limit');
});

test('invalid arguments raise', async () => {
  const db = await setup();
  for (const [c, l] of [[0, 5], [-1, 5], [1, 0], [1001, 5000]]) {
    await assert.rejects(db.query(`SELECT public.consume_rate_limit('${KEY}', ${c}, ${l})`), /invalid rate limit/);
  }
});

test('NULL arguments raise (review finding 7: the NULL guard was untested)', async () => {
  const db = await setup();
  await assert.rejects(db.query(`SELECT public.consume_rate_limit(NULL, 1, 5)`), /invalid rate limit/);
  await assert.rejects(db.query(`SELECT public.consume_rate_limit('${KEY}', NULL, 5)`), /invalid rate limit/);
  await assert.rejects(db.query(`SELECT public.consume_rate_limit('${KEY}', 1, NULL)`), /invalid rate limit/);
});

test('a new hour starts a fresh bucket', async () => {
  const db = await setup();
  // now() cannot be controlled from here, so simulate a maxed-out bucket from the previous hour by
  // inserting it directly, then prove the current hour's charge is independent of it (review finding 7).
  await db.exec(`INSERT INTO public.mcp_rate_buckets (api_key_id, window_start, used)
                 VALUES ('${KEY}', date_trunc('hour', now(), 'UTC') - interval '1 hour', 5)`);
  assert.equal(await consume(db, 5, 5), true, 'the current hour has its own counter, unaffected by the stale one');
  const rows = (await db.query(`SELECT window_start, used FROM public.mcp_rate_buckets ORDER BY window_start`)).rows;
  assert.equal(rows.length, 2, 'the stale window and the current window are separate rows');
  assert.equal(rows[1].used, 5);
});

test('grants: service_role only; RLS on; foreign defaults revoked', async () => {
  const db = await setup();
  const { rows } = await db.query(`
    SELECT r, has_function_privilege(r, 'public.consume_rate_limit(uuid,integer,integer)', 'execute') AS fn,
              has_table_privilege(r, 'public.mcp_rate_buckets', 'select') AS tbl
    FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
  assert.deepEqual(rows, [
    { r: 'anon', fn: false, tbl: false }, { r: 'authenticated', fn: false, tbl: false },
    { r: 'ext_app_reader', fn: false, tbl: false }, { r: 'service_role', fn: true, tbl: true },
  ]);
  const rls = (await db.query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_rate_buckets'::regclass`)).rows[0];
  assert.equal(rls.relrowsecurity, true);
});
