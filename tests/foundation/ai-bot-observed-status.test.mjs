// tests/foundation/ai-bot-observed-status.test.mjs
// ai_bot_traffic.status_code: stored by the server paths, kept through the cross-path merge and counted
// per bot by get_ai_bot_observed_status (migration 20261231200034).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const DEDUP = read('../../supabase/migrations/20261231200005_ai_bot_traffic_cross_path_dedup.sql');
const MIGRATION = read('../../supabase/migrations/20261231200034_ai_bot_observed_status.sql');
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

const SCHEMA = `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE public.ai_bot_traffic (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, bot_type text, bot_name text,
    user_agent text, url text NOT NULL, referrer text, js_executed boolean DEFAULT false,
    probe_triggered boolean DEFAULT false, session_id text, ip_address text, request_type text,
    source text NOT NULL DEFAULT 'js_tag', server_signal text, country_code text, region_code text,
    detected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());`;

async function withDb(fn) {
  const pg = new PGlite();
  try {
    await pg.exec(SCHEMA);
    await pg.exec(DEDUP);
    await pg.exec(MIGRATION);
    await fn(pg);
  } finally { await pg.close(); }
}

const ins = (pg, { site = S1, bot = 'GPTBot', url = '/a', source = 'server_log', seen, at = null, status = null, signal = null }) =>
  pg.query(`INSERT INTO public.ai_bot_traffic (site_id, bot_name, url, source, seen_by, detected_at, status_code, server_signal)
            VALUES ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()), $7, $8)`,
    [site, bot, url, source, seen ?? null, at, status, signal]);

test('merge keeps the first status and fills it from a later server channel', async () => {
  await withDb(async (pg) => {
    await ins(pg, { url: 'https://a.se/x', source: 'js_tag', seen: ['js_tag'], at: '2026-12-20 10:00:00Z' });
    await ins(pg, { url: '/x', seen: ['cloudflare'], at: '2026-12-20 10:00:02Z', status: 403 });
    await ins(pg, { url: 'https://a.se/x', seen: ['server_hit'], at: '2026-12-20 10:00:03Z', status: 200 });
    const r = (await pg.query(`SELECT status_code, seen_by FROM public.ai_bot_traffic`)).rows;
    assert.equal(r.length, 1);
    assert.equal(r[0].status_code, 403);
    assert.deepEqual(r[0].seen_by, ['js_tag', 'cloudflare', 'server_hit']);
  });
});

test('status_code outside 100-599 is refused', async () => {
  await withDb(async (pg) => {
    await assert.rejects(ins(pg, { status: 99 }));
    await assert.rejects(ins(pg, { status: 600 }));
  });
});

test('get_ai_bot_observed_status counts per class, leaves out honeypot, other sites and old rows', async () => {
  await withDb(async (pg) => {
    const hit = (bot, status, extra = {}) => ins(pg, { bot, status, url: `/p${Math.random()}`, seen: ['server_hit'], ...extra });
    for (const s of [200, 204, 301, 403, 404, 429, 503]) await hit('GPTBot', s);
    await hit('GPTBot', null, { source: 'js_tag', seen: ['js_tag'] });
    await hit('GPTBot', 404, { signal: 'honeypot' });
    await hit('GPTBot', 403, { site: S2 });
    await hit('GPTBot', 403, { at: new Date(Date.now() - 40 * 864e5).toISOString() });
    await hit('ClaudeBot', 200);
    const r = (await pg.query(`SELECT * FROM public.get_ai_bot_observed_status($1, 30) ORDER BY bot_name`, [S1])).rows;
    assert.deepEqual(r.map((x) => x.bot_name), ['ClaudeBot', 'GPTBot']);
    const g = r[1];
    assert.deepEqual(
      [g.with_status, g.s2xx, g.s3xx, g.s4xx, g.s429, g.s5xx, g.without_status].map(Number),
      [7, 2, 1, 2, 1, 1, 1],
    );
  });
});

test('RPC is SECURITY INVOKER (RLS decides the rows) and closed to anon', () => {
  assert.match(MIGRATION, /get_ai_bot_observed_status[\s\S]*?SECURITY INVOKER/);
  assert.match(MIGRATION, /REVOKE ALL ON FUNCTION public\.get_ai_bot_observed_status\(uuid, integer\) FROM PUBLIC, anon/);
});

test('both server paths store the status; the browser layer does not', () => {
  assert.match(read('../../supabase/functions/server-hit/index.ts'), /status_code: httpStatus\(raw\.status\)/);
  const cf = read('../../supabase/functions/cloudflare-ingest/index.ts');
  assert.match(cf.slice(cf.indexOf("from('ai_bot_traffic')")), /status_code:/);
  assert.doesNotMatch(read('../../supabase/functions/ai-bot-tracker/index.ts'), /status_code/);
});
