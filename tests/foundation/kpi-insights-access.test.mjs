import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Executes the real generate-kpi-insights handler. Supabase and Anthropic are mocked; the
// user-scoped client stands in for RLS on `sites`. A signed-in user must own the site before
// any service-role write (agent_runs, kpi_ai_insights) or AI call.
const siteId = '11111111-1111-4111-8111-111111111111';

function endpoint({ validUser = true, allowedSite = true } = {}) {
  let handler;
  const calls = { writes: [], anthropic: 0, userAuthHeaders: [] };
  const query = (table) => {
    const q = {
      select() { return q; }, eq() { return q; }, single: async () => ({ data: { id: 'run-1' }, error: null }),
      insert() { calls.writes.push(table); return q; },
      update() { calls.writes.push(table); return q; },
      upsert: async () => { calls.writes.push(table); return { error: null }; },
    };
    return q;
  };
  const service = { from: query };
  const userClient = {
    auth: { getUser: async () => ({ data: { user: validUser ? { id: 'u1' } : null }, error: null }) },
    from(table) {
      assert.equal(table, 'sites');
      const q = { select() { return q; }, eq() { return q; },
        maybeSingle: async () => ({ data: allowedSite ? { id: siteId } : null, error: null }) };
      return q;
    },
  };
  const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', ANTHROPIC_API_KEY: 'k' };
  const supabaseModule = { createClient: (_u, key, options) => {
    if (key === 'service') return service;
    assert.equal(key, 'anon');
    calls.userAuthHeaders.push(options?.global?.headers?.Authorization);
    return userClient;
  } };
  const globals = {
    Request, Response, URL, setTimeout, clearTimeout, Date, JSON, Math,
    console: { log() {}, warn() {}, error() {} },
    Deno: { env: { get: (k) => env[k] }, serve: (fn) => { handler = fn; } },
    fetch: async () => {
      calls.anthropic++;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"insights":[]}' }], usage: {} }), { status: 200 });
    },
  };
  const load = (path) => {
    const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    runInNewContext(code, {
      ...globals, exports,
      require(specifier) {
        if (specifier.endsWith('_shared/supabase.ts') || specifier === './supabase.ts') return supabaseModule;
        if (specifier.endsWith('_shared/site-access.ts')) return load('../../supabase/functions/_shared/site-access.ts');
        throw new Error(`Unhandled dependency: ${specifier}`);
      },
    });
    return exports;
  };
  load('../../supabase/functions/generate-kpi-insights/index.ts');
  return { handler, calls };
}

const request = (body = { siteId, year: 2026, monthlyData: [{ monthName: 'Jan', sessions: 5, uniqueUsers: 4, conversionRate: 1 }] }) =>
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
  });
}

test('generate-kpi-insights lets the site owner through, checking access with the caller\'s token', async () => {
  const { handler, calls } = endpoint();
  await handler(request());
  assert.deepEqual(calls.userAuthHeaders, ['Bearer session']);
  assert.equal(calls.anthropic, 1);
  assert.ok(calls.writes.includes('kpi_ai_insights'));
});
