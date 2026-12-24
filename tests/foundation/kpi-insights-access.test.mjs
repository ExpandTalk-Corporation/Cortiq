import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandler } from './ts-handler.mjs';

// Executes the real generate-kpi-insights handler. Supabase and Anthropic are mocked; the
// user-scoped client stands in for RLS on `sites` and for get_kpi_monthly's own ownership check.
// A signed-in user must own the site before any service-role write (agent_runs, kpi_ai_insights) or
// AI call, and every number the model sees comes from get_kpi_monthly, never from the request.
const siteId = '11111111-1111-4111-8111-111111111111';
const rows2026 = [
  { month: '2026-01', sessions: 1200, unique_users: 900, page_views: 3400, avg_duration: 61.4 },
  { month: '2026-02', sessions: 1500, unique_users: 1100, page_views: 4100, avg_duration: 58 },
];
const rows2025 = [{ month: '2025-01', sessions: 1000, unique_users: 800, page_views: 2900, avg_duration: 55 }];

function endpoint({ validUser = true, allowedSite = true, kpiError = false, current = rows2026, replies } = {}) {
  const calls = { writes: [], anthropic: 0, prompts: [], userAuthHeaders: [], rpc: [], upserts: [], runUpdates: [] };
  const query = (table) => {
    const q = {
      select() { return q; }, eq() { return q; }, single: async () => ({ data: { id: 'run-1' }, error: null }),
      insert() { calls.writes.push(table); return q; },
      update(row) { calls.writes.push(table); if (table === 'agent_runs') calls.runUpdates.push(row); return q; },
      upsert: async (row) => { calls.writes.push(table); calls.upserts.push(row); return { error: null }; },
    };
    return q;
  };
  const service = {
    from: query,
    rpc: () => { throw new Error('get_kpi_monthly must run with the caller\'s token'); },
  };
  const userClient = {
    auth: { getUser: async () => ({ data: { user: validUser ? { id: 'u1' } : null }, error: null }) },
    from(table) {
      assert.equal(table, 'sites');
      const q = { select() { return q; }, eq() { return q; },
        maybeSingle: async () => ({ data: allowedSite ? { id: siteId } : null, error: null }) };
      return q;
    },
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      if (kpiError) return { data: null, error: { message: 'boom' } };
      return { data: args.p_from.startsWith('2026') ? current : rows2025, error: null };
    },
  };
  const queue = [...(replies ?? ['{"insights":[]}'])];
  const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', ANTHROPIC_API_KEY: 'k' };
  const handler = loadHandler(new URL('../../supabase/functions/generate-kpi-insights/index.ts', import.meta.url), {
    env,
    fetch: async (_url, init) => {
      calls.anthropic++;
      calls.prompts.push(JSON.parse(init.body));
      const text = queue.length > 1 ? queue.shift() : queue[0];
      return new Response(JSON.stringify({ content: [{ type: 'text', text }], usage: {} }), { status: 200 });
    },
    mocks: {
      // '/supabase.ts' also matches _shared/site-access.ts's own './supabase.ts' import.
      '/supabase.ts': { createClient: (_u, key, options) => {
        if (key === 'service') return service;
        assert.equal(key, 'anon');
        calls.userAuthHeaders.push(options?.global?.headers?.Authorization);
        return userClient;
      } },
    },
  });
  return { handler, calls };
}

const request = (body = { siteId, year: 2026, monthlyData: [{ monthName: 'Jan', sessions: 987654, uniqueUsers: 4, conversionRate: 1 }] }) =>
  new Request('https://example.invalid/fn', { method: 'POST', headers: { Authorization: 'Bearer session' }, body: JSON.stringify(body) });

for (const scenario of [
  { label: 'an invalid session', options: { validUser: false }, status: 401 },
  { label: "another tenant's site", options: { allowedSite: false }, status: 403 },
]) {
  test(`generate-kpi-insights rejects ${scenario.label} before writes or the AI call`, async () => {
    const { handler, calls } = endpoint(scenario.options);
    const response = await handler(request());
    assert.equal(response.status, scenario.status);
    assert.deepEqual(calls.writes, []);
    assert.equal(calls.anthropic, 0);
    assert.deepEqual(calls.rpc, []);
  });
}

test('generate-kpi-insights lets the site owner through, checking access with the caller\'s token', async () => {
  const { handler, calls } = endpoint();
  await handler(request());
  assert.ok(calls.userAuthHeaders.every((h) => h === 'Bearer session'));
  assert.equal(calls.anthropic, 1);
  assert.ok(calls.writes.includes('kpi_ai_insights'));
});

test('generate-kpi-insights reads KPI numbers from get_kpi_monthly and ignores client-supplied numbers', async () => {
  const { handler, calls } = endpoint();
  await handler(request());
  assert.deepEqual(calls.rpc.map((c) => [c.name, c.args.p_site_id, c.args.p_from, c.args.p_to]), [
    ['get_kpi_monthly', siteId, '2026-01-01', '2026-12-31'],
    ['get_kpi_monthly', siteId, '2025-01-01', '2025-12-31'],
  ]);
  const prompt = calls.prompts[0].messages[0].content;
  assert.ok(!prompt.includes('987654'), 'client monthlyData must never reach the model');
  assert.match(prompt, /m1 \| Sessions, whole year \| 2700/);
  assert.match(prompt, /\{\{mN\}\}/);
  assert.equal(calls.prompts[0].model, 'claude-opus-5-6');
});

test('generate-kpi-insights makes no AI call when KPI data cannot be read', async () => {
  const { handler, calls } = endpoint({ kpiError: true });
  const response = await handler(request());
  assert.equal(response.status, 503);
  assert.equal(calls.anthropic, 0);
  assert.ok(!calls.writes.includes('kpi_ai_insights'));
});

test('generate-kpi-insights makes no AI call for a year without sessions', async () => {
  const { handler, calls } = endpoint({ current: [] });
  const body = await (await handler(request())).json();
  assert.deepEqual(body.insights, []);
  assert.equal(calls.anthropic, 0);
});

test('generate-kpi-insights keeps cited insights, retries once, then drops bare numbers and records them', async () => {
  const good = { type: 'Trend', title: 'Growth', insight: 'Sessions reached {{m1}} this year.', action: 'Keep publishing.' };
  const bad = { type: 'Warning', title: 'Drop', insight: 'Sessions fell 40% in March.', action: 'Check tags.' };
  const { handler, calls } = endpoint({ replies: [JSON.stringify({ insights: [good, bad] }), JSON.stringify({ insights: [bad] })] });
  const body = await (await handler(request())).json();
  assert.equal(calls.anthropic, 2, 'one retry');
  assert.equal(body.insights.length, 1);
  assert.equal(body.insights[0].insight, 'Sessions reached 2,700 this year.');
  assert.deepEqual(body.insights[0].factIds, ['m1']);
  assert.equal(body.rejected, 1);
  const stored = calls.upserts.find((r) => r.site_id === siteId);
  assert.equal(stored.insights_json.length, 1);
  const snapshot = calls.runUpdates.map((u) => u.data_snapshot).filter(Boolean).at(-1);
  assert.equal(snapshot.rejected.length, 1);
  assert.ok(snapshot.facts.length > 0);
});

test('generate-kpi-insights rejects a missing or out-of-range year', async () => {
  const { handler, calls } = endpoint();
  const response = await handler(request({ siteId, year: 1999 }));
  assert.equal(response.status, 400);
  assert.equal(calls.anthropic, 0);
});
