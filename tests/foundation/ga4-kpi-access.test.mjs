import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Executes the real GA4 handlers that read a site's property with the service role. Supabase, Google OAuth and
// GA4 are mocked; the user-scoped client stands in for RLS on `sites` and `user_roles`.
const siteId = '11111111-1111-4111-8111-111111111111';

function transpile(url) {
  return ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

/**
 * options:
 *   validUser      the JWT resolves to a user
 *   allowedSite    RLS lets the caller see the site (owner or org member)
 *   siteOwner      the caller is sites.user_id (else an org member)
 *   orgAdmin       is_org_admin() for the site's organization
 *   platformAdmin  the caller has the platform 'admin' role
 */
function endpoint(name, {
  validUser = true, allowedSite = true, siteOwner = true, orgAdmin = false, platformAdmin = true,
} = {}) {
  let handler;
  const calls = { service: [], google: 0, getUserTokens: [], userAuthHeaders: [], rpc: [] };
  const service = {
    from(table) {
      calls.service.push(table);
      const query = {
        select() { return query; }, eq() { return query; },
        single: async () => ({ data: { ga_property_id: '987654', ga_integration_enabled: true, site_name: 'Test' }, error: null }),
        maybeSingle: async () => ({ data: { ga_property_id: '987654', ga_integration_enabled: true, site_name: 'Test' }, error: null }),
      };
      return query;
    },
  };
  const userClient = {
    auth: { getUser: async (token) => { calls.getUserTokens.push(token); return { data: { user: validUser ? { id: 'owner' } : null }, error: null }; } },
    from(table) {
      assert.ok(table === 'sites' || table === 'user_roles', `unexpected user-scoped table ${table}`);
      let columns = '';
      const query = {
        select(c) { columns = c; return query; }, eq() { return query; },
        maybeSingle: async () => {
          if (table === 'user_roles') return { data: platformAdmin ? { role: 'admin' } : null, error: null };
          if (!allowedSite) return { data: null, error: null };
          if (columns.includes('user_id')) {
            return { data: { user_id: siteOwner ? 'owner' : 'someone-else', organization_id: 'org-1' }, error: null };
          }
          return { data: { id: siteId }, error: null };
        },
      };
      return query;
    },
    rpc: async (fn) => { calls.rpc.push(fn); return { data: fn === 'is_org_admin' ? orgAdmin : null, error: null }; },
  };
  const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', GA4_SERVICE_ACCOUNT_KEY: '' };
  const cache = new Map();
  function load(url) {
    if (cache.has(url.href)) return cache.get(url.href);
    const exports = {};
    cache.set(url.href, exports);
    runInNewContext(transpile(url), {
      exports, Request, Response, URL, setTimeout, clearTimeout, crypto, TextEncoder, btoa, atob, performance,
      console: { log() {}, warn() {}, error() {} },
      Deno: { env: { get: key => env[key] } },
      fetch: async () => { calls.google++; throw new Error('Unexpected outbound request'); },
      require(specifier) {
        if (specifier.startsWith('.')) return load(new URL(specifier, url));
        if (specifier.includes('http/server')) return { serve: fn => { handler = fn; } };
        if (specifier.includes('supabase-js')) return { createClient: (_url, key, options) => {
          if (key === 'service') return service;
          assert.equal(key, 'anon');
          calls.userAuthHeaders.push(options?.global?.headers?.Authorization);
          return userClient;
        } };
        throw new Error(`Unhandled dependency: ${specifier}`);
      },
    });
    return exports;
  }
  load(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url));
  return { handler, calls };
}

// A past range that every function accepts (ga4-import allows at most 92 days).
const RANGE = { startDate: '2026-10-01', endDate: '2026-10-31' };

function request(body = { siteId, ...RANGE, comparisonStartDate: '2025-10-01', comparisonEndDate: '2025-10-31' },
  authorization = 'Bearer session') {
  return new Request('https://example.invalid/fn', {
    method: 'POST',
    headers: authorization ? { Authorization: authorization } : {},
    body: JSON.stringify(body),
  });
}

const SITE_FUNCTIONS = ['ga4-kpi-dashboard', 'ga4-search-terms', 'ga4-ai-traffic', 'ga4-import'];
const DEBUG_FUNCTIONS = ['ga4-kpi-dashboard-debug', 'ga4-search-terms-debug'];
const FUNCTIONS = [...SITE_FUNCTIONS, ...DEBUG_FUNCTIONS];

for (const name of SITE_FUNCTIONS) {
  for (const scenario of [
    { label: 'missing authentication', authorization: '', status: 401 },
    { label: 'invalid session', options: { validUser: false }, status: 401 },
    { label: 'another tenant site', options: { allowedSite: false }, status: 403 },
    { label: 'non-UUID site id', body: { siteId: 'x', ...RANGE }, status: 400 },
  ]) {
    test(`${name} rejects ${scenario.label} before service-role reads or GA4`, async () => {
      const { handler, calls } = endpoint(name, scenario.options);
      const response = await handler(request(scenario.body, scenario.authorization ?? 'Bearer session'));
      assert.equal(response.status, scenario.status);
      assert.deepEqual(calls.service, []);
      assert.equal(calls.google, 0);
    });
  }

  test(`${name} lets a site owner through to the site config lookup`, async () => {
    const { handler, calls } = endpoint(name);
    await handler(request());
    assert.deepEqual(calls.getUserTokens, ['session']);
    assert.deepEqual(calls.userAuthHeaders, ['Bearer session']);
    assert.ok(calls.service.includes('sites'), 'authorized request reads site config');
  });

  for (const [label, startDate, endDate] of [
    ['a non-ISO date', '2026/10/01', '2026-10-31'],
    ['an impossible date', '2026-02-30', '2026-03-05'],
    ['a date before GA4 existed', '2010-01-01', '2010-01-31'],
    ['a future date', '2026-10-01', '2099-01-01'],
    ['an end before the start', '2026-10-31', '2026-10-01'],
  ]) {
    test(`${name} rejects ${label} with invalid_date_range before service-role reads`, async () => {
      const { handler, calls } = endpoint(name);
      const response = await handler(request({ siteId, startDate, endDate }));
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, 'invalid_date_range');
      assert.deepEqual(calls.service, []);
      assert.equal(calls.google, 0);
    });
  }

  test(`${name} answers a missing GA4 service account with a fixed code only`, async () => {
    const { handler, calls } = endpoint(name);
    const response = await handler(request());
    const text = await response.text();
    assert.equal(JSON.parse(text).error, 'ga4_credentials_missing');
    assert.equal(calls.google, 0);
    assert.ok(!text.includes('987654'), 'property id is not echoed');
  });
}

for (const name of DEBUG_FUNCTIONS) {
  for (const scenario of [
    { label: 'missing authentication', authorization: '', status: 401 },
    { label: 'invalid session', options: { validUser: false }, status: 401 },
    { label: 'a signed-in user who is not a platform admin', options: { platformAdmin: false }, status: 403 },
    { label: 'non-UUID site id', body: { siteId: 'x', ...RANGE }, status: 400 },
    { label: 'an invalid date', body: { siteId, startDate: '2026-10-31', endDate: '2026-10-01' }, status: 400 },
  ]) {
    test(`${name} rejects ${scenario.label} before service-role reads or GA4`, async () => {
      const { handler, calls } = endpoint(name, scenario.options);
      const response = await handler(request(scenario.body, scenario.authorization ?? 'Bearer session'));
      assert.equal(response.status, scenario.status);
      assert.deepEqual(calls.service, []);
      assert.equal(calls.google, 0);
    });
  }

  test(`${name} lets a platform admin through and returns no site settings`, async () => {
    const { handler, calls } = endpoint(name);
    const response = await handler(request());
    const text = await response.text();
    assert.ok(calls.service.includes('sites'));
    const body = JSON.parse(text);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'ga4_credentials_missing');
    assert.ok(!text.includes('987654'), 'property id is not echoed');
    assert.ok(!text.includes('Test'), 'site name is not echoed');
  });
}

test('ga4-import refuses an organization member who is not an org admin, before service-role reads', async () => {
  const { handler, calls } = endpoint('ga4-import', { siteOwner: false, orgAdmin: false });
  const response = await handler(request());
  assert.equal(response.status, 403);
  assert.deepEqual(calls.rpc, ['is_org_admin']);
  assert.deepEqual(calls.service, []);
  assert.equal(calls.google, 0);
});

test('ga4-import lets an organization admin through', async () => {
  const { handler, calls } = endpoint('ga4-import', { siteOwner: false, orgAdmin: true });
  await handler(request());
  assert.ok(calls.service.includes('sites'));
});

test('ga4-import caps one import at 92 days', async () => {
  const { handler, calls } = endpoint('ga4-import');
  const response = await handler(request({ siteId, startDate: '2026-01-01', endDate: '2026-11-30' }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_date_range');
  assert.deepEqual(calls.service, []);
});

test('ga4-kpi-dashboard rejects a request with neither a date range nor a year, after the access check', async () => {
  const { handler, calls } = endpoint('ga4-kpi-dashboard');
  const response = await handler(request({ siteId }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_date_range');
  assert.deepEqual(calls.getUserTokens, ['session'], 'access is checked first');
  assert.deepEqual(calls.service, []);
  assert.equal(calls.google, 0);
});

test('ga4-kpi-dashboard still accepts the legacy year input', async () => {
  const { handler, calls } = endpoint('ga4-kpi-dashboard');
  await handler(request({ siteId, year: 2025 }));
  assert.ok(calls.service.includes('sites'), 'year-only request reaches the site config lookup');
});

test('config.toml requires a JWT for the GA4 dashboard functions', () => {
  const toml = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8');
  for (const name of FUNCTIONS) {
    const block = toml.match(new RegExp(`\\[functions\\.${name}\\]\\s*\\nverify_jwt\\s*=\\s*(\\w+)`));
    assert.ok(block, `${name} block missing`);
    assert.equal(block[1], 'true');
  }
});

// ---- ga4-guard helpers ----
const guard = (() => {
  const exports = {};
  runInNewContext(transpile(new URL('../../supabase/functions/_shared/ga4-guard.ts', import.meta.url)), {
    exports, Response, console: { log() {}, warn() {}, error() {} },
  });
  return exports;
})();

test('ga4Range validates format, bounds, order and length', () => {
  const today = new Date('2026-12-08T12:00:00Z');
  assert.deepEqual({ ...guard.ga4Range('2026-11-01', '2026-11-30', { today }) }, { startDate: '2026-11-01', endDate: '2026-11-30' });
  assert.equal(guard.ga4Range('2026-11-1', '2026-11-30', { today }), null);
  assert.equal(guard.ga4Range('2026-02-29', '2026-03-01', { today }), null);
  assert.equal(guard.ga4Range('2015-08-13', '2015-08-20', { today }), null);
  assert.equal(guard.ga4Range('2026-12-01', '2026-12-10', { today }), null, 'more than one day ahead');
  assert.ok(guard.ga4Range('2026-12-01', '2026-12-09', { today }), 'tomorrow is allowed (time zones ahead of UTC)');
  assert.equal(guard.ga4Range('2026-01-01', '2026-11-30', { today, maxDays: 92 }), null);
  assert.equal(guard.ga4Range('2026-11-01', undefined, { today, defaultDays: 30 }), null, 'one date alone is invalid');
  assert.deepEqual({ ...guard.ga4Range(undefined, undefined, { today, defaultDays: 30 }) }, { startDate: '2026-11-09', endDate: '2026-12-08' });
});

test('redact strips tokens, keys and JWTs', () => {
  const text = guard.redact('Bearer abc.def ya29.secret {"access_token":"x","private_key":"y"} eyJa.eyJb.sig -----BEGIN PRIVATE KEY-----\nzzz\n-----END PRIVATE KEY-----');
  for (const secret of ['abc.def', 'ya29.secret', '"x"', '"y"', 'eyJa', 'zzz']) assert.ok(!text.includes(secret), secret);
});

test('upstreamError maps Google statuses to fixed codes without the body', async () => {
  const body = (status) => JSON.stringify({ error: { status, message: 'property 987654 secret detail' } });
  const cases = [
    [403, 'PERMISSION_DENIED', 'ga4_permission_denied', 502],
    [404, 'NOT_FOUND', 'ga4_property_not_found', 502],
    [429, 'RESOURCE_EXHAUSTED', 'ga4_quota_exceeded', 503],
    [500, 'INTERNAL', 'ga4_request_failed', 502],
  ];
  for (const [http, googleStatus, code, status] of cases) {
    const err = await guard.upstreamError(new Response(body(googleStatus), { status: http }), 'test');
    assert.equal(err.code, code);
    assert.equal(err.status, status);
    assert.deepEqual({ ...err.upstream }, { httpStatus: http, googleStatus });
    assert.ok(!JSON.stringify(guard.ga4ErrorBody(err.code)).includes('987654'));
  }
});
