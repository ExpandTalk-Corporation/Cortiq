// tests/foundation/ai-bot-traffic-dedup.test.mjs
// One AI-bot request seen by several ingest paths (browser layer, server-hit, cloudflare-ingest)
// must be one ai_bot_traffic row (migration 20261231200005).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const MIGRATION = read('../../supabase/migrations/20261231200005_ai_bot_traffic_cross_path_dedup.sql');
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

const SCHEMA = `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE TABLE public.ai_bot_traffic (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, bot_type text, bot_name text,
    user_agent text, url text NOT NULL, referrer text, js_executed boolean DEFAULT false,
    probe_triggered boolean DEFAULT false, session_id text, ip_address text, request_type text,
    source text NOT NULL DEFAULT 'js_tag', server_signal text, country_code text, region_code text,
    detected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());`;

async function withDb(seed, fn) {
  const pg = new PGlite();
  try {
    await pg.exec(SCHEMA);
    if (seed) await pg.exec(seed);
    await pg.exec(MIGRATION);
    await fn(pg);
  } finally { await pg.close(); }
}

const ins = (pg, { site = S1, bot = 'GPTBot', url, source = 'server_log', seen, at = '2026-12-04 10:00:00Z', js = false, session = null }) =>
  pg.query(`INSERT INTO public.ai_bot_traffic (site_id, bot_name, url, source, seen_by, detected_at, js_executed, session_id, request_type)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'training')`, [site, bot, url, source, seen ?? null, at, js, session]);

const rows = async (pg) => (await pg.query(`SELECT * FROM public.ai_bot_traffic ORDER BY detected_at, id`)).rows;

test('ai_bot_path_key: scheme, host, query, fragment and trailing slash are ignored', async () => {
  await withDb(null, async (pg) => {
    const k = async (u) => (await pg.query(`SELECT public.ai_bot_path_key($1) k`, [u])).rows[0].k;
    assert.equal(await k('https://a.se/Blog/?x=1#y'), '/blog');
    assert.equal(await k('/blog'), '/blog');
    assert.equal(await k('https://a.se'), '/');
    assert.equal(await k('/'), '/');
  });
});

test('server-hit + cloudflare + browser reports of one request become one row; server evidence wins', async () => {
  await withDb(null, async (pg) => {
    await ins(pg, { url: '/blog', seen: ['cloudflare'] });
    await ins(pg, { url: 'https://a.se/blog/', seen: ['server_hit'], at: '2026-12-04 10:00:02Z' });
    await ins(pg, { url: 'https://a.se/blog?utm=x', source: 'js_tag', seen: ['js_tag'], at: '2026-12-04 10:00:20Z', js: true, session: 's1' });
    const r = await rows(pg);
    assert.equal(r.length, 1);
    assert.deepEqual(r[0].seen_by, ['cloudflare', 'server_hit', 'js_tag']);
    assert.equal(r[0].source, 'server_log');
    assert.equal(r[0].js_executed, true);
    assert.equal(r[0].session_id, 's1');
  });
});

test('browser first, server later: merged and source becomes server_log', async () => {
  await withDb(null, async (pg) => {
    await ins(pg, { url: 'https://a.se/x', source: 'js_tag', seen: ['js_tag'], js: true });
    await ins(pg, { url: '/x', seen: ['cloudflare'], at: '2026-12-04 10:00:05Z' });
    const r = await rows(pg);
    assert.equal(r.length, 1);
    assert.equal(r[0].source, 'server_log');
    assert.equal(r[0].js_executed, true);
  });
});

test('same channel twice = two requests; other bot, path, site or >30 s = separate rows', async () => {
  await withDb(null, async (pg) => {
    await ins(pg, { url: '/a', seen: ['cloudflare'] });
    await ins(pg, { url: '/a', seen: ['cloudflare'], at: '2026-12-04 10:00:01Z' });
    // Each server_hit report pairs with one cloudflare row: two requests, two rows.
    await ins(pg, { url: 'https://a.se/a', seen: ['server_hit'], at: '2026-12-04 10:00:01Z' });
    await ins(pg, { url: 'https://a.se/a', seen: ['server_hit'], at: '2026-12-04 10:00:02Z' });
    await ins(pg, { url: '/a', bot: 'ClaudeBot', seen: ['server_hit'] });
    await ins(pg, { url: '/b', seen: ['server_hit'] });
    await ins(pg, { url: '/a', site: S2, seen: ['server_hit'] });
    await ins(pg, { url: 'https://a.se/a', seen: ['server_hit'], at: '2026-12-04 10:01:00Z' });
    const r = await rows(pg);
    assert.equal(r.length, 6);
    assert.equal(r.filter((x) => x.seen_by.length === 2).length, 2);
  });
});

test('rows from old function versions (no seen_by) get their channel from source + url shape', async () => {
  await withDb(null, async (pg) => {
    await ins(pg, { url: '/p' });                                             // cloudflare-ingest
    await ins(pg, { url: 'https://a.se/p', at: '2026-12-04 10:00:01Z' });     // server-hit
    const r = await rows(pg);
    assert.equal(r.length, 1);
    assert.deepEqual(r[0].seen_by, ['cloudflare', 'server_hit']);
  });
});

test('multi-row insert (server-hit batch) merges against existing rows and keeps distinct hits', async () => {
  await withDb(null, async (pg) => {
    await ins(pg, { url: '/m', seen: ['cloudflare'] });
    await pg.query(`INSERT INTO public.ai_bot_traffic (site_id, bot_name, url, source, seen_by, detected_at) VALUES
      ($1, 'GPTBot', 'https://a.se/m', 'server_log', ARRAY['server_hit'], '2026-12-04 10:00:01Z'),
      ($1, 'GPTBot', 'https://a.se/m', 'server_log', ARRAY['server_hit'], '2026-12-04 10:00:01Z')`, [S1]);
    assert.equal((await rows(pg)).length, 2);
  });
});

test('one-off cleanup deletes only unambiguous server_hit/cloudflare pairs, keeping the earlier row', async () => {
  // Rows written before the trigger exists (seed runs before the migration).
  const seed = `INSERT INTO public.ai_bot_traffic (id, site_id, bot_name, user_agent, ip_address, url, source, detected_at) VALUES
    ('00000000-0000-4000-8000-000000000001', '${S1}', 'GPTBot', 'ua', '1.2.3.0', '/d',            'server_log', '2026-12-01 10:00:00Z'),
    ('00000000-0000-4000-8000-000000000002', '${S1}', 'GPTBot', 'ua', '1.2.3.0', 'https://a.se/d', 'server_log', '2026-12-01 10:00:01Z'),
    -- different IP: not provably the same request
    ('00000000-0000-4000-8000-000000000003', '${S1}', 'GPTBot', 'ua', '9.9.9.0', '/e',            'server_log', '2026-12-01 11:00:00Z'),
    ('00000000-0000-4000-8000-000000000004', '${S1}', 'GPTBot', 'ua', '1.2.3.0', 'https://a.se/e', 'server_log', '2026-12-01 11:00:01Z'),
    -- ambiguous chain: two cloudflare rows around one server_hit row
    ('00000000-0000-4000-8000-000000000005', '${S1}', 'GPTBot', 'ua', '1.2.3.0', '/f',            'server_log', '2026-12-01 12:00:00Z'),
    ('00000000-0000-4000-8000-000000000006', '${S1}', 'GPTBot', 'ua', '1.2.3.0', 'https://a.se/f', 'server_log', '2026-12-01 12:00:01Z'),
    ('00000000-0000-4000-8000-000000000007', '${S1}', 'GPTBot', 'ua', '1.2.3.0', '/f',            'server_log', '2026-12-01 12:00:02Z'),
    -- browser + server: never deleted historically
    ('00000000-0000-4000-8000-000000000008', '${S1}', 'GPTBot', 'ua', '1.2.3.0', '/g',            'server_log', '2026-12-01 13:00:00Z'),
    ('00000000-0000-4000-8000-000000000009', '${S1}', 'GPTBot', 'ua', '1.2.3.0', 'https://a.se/g', 'js_tag',     '2026-12-01 13:00:01Z');`;
  await withDb(seed, async (pg) => {
    const r = await rows(pg);
    const ids = r.map((x) => x.id.slice(-1));
    assert.deepEqual(ids, ['1', '3', '4', '5', '6', '7', '8', '9']);
    assert.deepEqual(r[0].seen_by, ['cloudflare', 'server_hit']);
    assert.equal(r[1].seen_by, null);
  });
});
