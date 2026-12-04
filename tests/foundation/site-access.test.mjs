import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Site access for dashboard Edge Functions that work with the service role.
// verify_jwt=true protects nothing (the publishable key is the legacy anon JWT), so each function
// must check the caller's session and their access to the site through RLS (_shared/site-access.ts)
// before any service-role read/write, external call or email. These tests run the real handlers
// with supabase-js and fetch mocked: an invalid session gets 401 and another tenant's site 403,
// both with no service-role operation and no outbound request; the owner gets through.

const siteId = '11111111-1111-4111-8111-111111111111';
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** A chainable stand-in for a service-role client that records every operation. */
function recordingClient(ops, results = {}) {
  const chain = (label) => new Proxy(() => {}, {
    get(_t, prop) {
      if (prop === 'then') {
        const value = results[label] ?? { data: null, error: null };
        return (resolve) => resolve(value);
      }
      return (..._args) => chain(label);
    },
  });
  return {
    from(table) { ops.push(`from:${table}`); return chain(`from:${table}`); },
    rpc(name) { ops.push(`rpc:${name}`); return chain(`rpc:${name}`); },
    storage: {
      from(bucket) {
        ops.push(`storage:${bucket}`);
        return new Proxy({}, { get: (_t, method) => async () => {
          ops.push(`storage:${bucket}.${String(method)}`);
          return results[`storage:${bucket}.${String(method)}`] ?? { data: null, error: { message: 'mock' } };
        } });
      },
    },
    auth: { getUser: async () => { ops.push('auth.getUser'); return { data: { user: null }, error: { message: 'service' } }; } },
  };
}

function endpoint(name, {
  validUser = true, allowedSite = true, siteLookupError = false, userEmail = 'owner@example.test',
  env: extraEnv = {}, results = {}, fetchResponse,
} = {}) {
  let handler;
  const calls = { service: [], fetch: [], getUserTokens: [], userAuthHeaders: [], siteLookups: 0 };
  const service = recordingClient(calls.service, results);
  const userClient = {
    auth: { getUser: async (token) => {
      calls.getUserTokens.push(token);
      return validUser
        ? { data: { user: { id: ownerId, email: userEmail } }, error: null }
        : { data: { user: null }, error: { message: 'invalid JWT' } };
    } },
    from(table) {
      assert.equal(table, 'sites', 'the caller-scoped client is only used for the site lookup');
      calls.siteLookups++;
      const q = {
        select() { return q; }, eq() { return q; },
        maybeSingle: async () => siteLookupError
          ? { data: null, error: { message: 'boom' } }
          : { data: allowedSite ? { id: siteId } : null, error: null },
      };
      return q;
    },
  };
  const env = {
    SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    ...extraEnv,
  };
  const cache = new Map();
  function load(url) {
    if (cache.has(url.href)) return cache.get(url.href);
    const exports = {};
    cache.set(url.href, exports);
    const code = ts.transpileModule(readFileSync(url, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    runInNewContext(code, {
      exports, Request, Response, URL, URLSearchParams, setTimeout, clearTimeout, crypto, TextEncoder, TextDecoder,
      btoa, atob, performance, Date, JSON, Math, Number, Set, Map, Promise, Error,
      console: { log() {}, warn() {}, error() {} },
      Deno: { env: { get: (key) => env[key] }, serve: (fn) => { handler = fn; } },
      fetch: async (input, init) => {
        calls.fetch.push({ url: String(input), init });
        if (fetchResponse) return fetchResponse(String(input), init);
        throw new Error('Unexpected outbound request');
      },
      require(specifier) {
        if (specifier.startsWith('.')) return load(new URL(specifier, url));
        if (specifier.includes('http/server')) return { serve: (fn) => { handler = fn; } };
        if (specifier.includes('x/xhr')) return {};
        if (specifier.includes('supabase-js')) return { createClient: (_url, key, options) => {
          if (key === 'service') return service;
          assert.equal(key, 'anon', 'only the service key or the anon key + caller JWT are expected');
          calls.userAuthHeaders.push(options?.global?.headers?.Authorization);
          return userClient;
        } };
        throw new Error(`Unhandled dependency: ${specifier}`);
      },
    });
    return exports;
  }
  load(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url));
  assert.equal(typeof handler, 'function', `${name} registers a handler`);
  return { handler, calls };
}

const post = (body, authorization = 'Bearer session') => new Request('https://example.invalid/fn', {
  method: 'POST',
  headers: authorization ? { Authorization: authorization, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

// Every dashboard function that takes a siteId from the client and then uses the service role.
const SITE_FUNCTIONS = {
  'ga4-ai-traffic': { siteId, startDate: '2026-01-01', endDate: '2026-01-31' },
  'ga4-import': { siteId, startDate: '2026-01-01', endDate: '2026-01-31' },
  'ga4-conversion-sync': { siteId, startDate: '2026-01-01', endDate: '2026-01-31' },
  'behavioral-analysis': { siteId },
  'sitekit-sync': { siteId, siteUrl: 'https://example.test/', googleApiKey: 'AIza-test' },
  'active-cookies': { site_id: siteId },
  'click-fraud-analysis': { siteId },
  'ga4-kpi-dashboard': { siteId, startDate: '2026-01-01', endDate: '2026-01-31' },
  'ga4-search-terms': { siteId, startDate: '2026-01-01', endDate: '2026-01-31' },
  'google-ads-import': { site_id: siteId },
  'paid-ads-analytics': { siteId },
  'generate-kpi-insights': { siteId, year: 2026, monthlyData: [{ monthName: 'Jan', sessions: 1 }] },
};

test('each site function imports the shared helper and calls it before the service role key is read', () => {
  for (const name of Object.keys(SITE_FUNCTIONS)) {
    const src = readFileSync(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url), 'utf8');
    assert.match(src, /from ['"]\.\.\/_shared\/site-access\.ts['"]/, `${name} imports _shared/site-access.ts`);
    const call = src.search(/requireSiteAccess(ForRequest)?\(/);
    assert.ok(call > 0, `${name} calls requireSiteAccess`);
  }
});

for (const [name, body] of Object.entries(SITE_FUNCTIONS)) {
  for (const scenario of [
    { label: 'a missing bearer token', options: {}, authorization: null, status: 401 },
    { label: 'an invalid session', options: { validUser: false }, status: 401 },
    { label: "another tenant's site", options: { allowedSite: false }, status: 403 },
    { label: 'a failed site lookup', options: { siteLookupError: true }, status: 503 },
  ]) {
    test(`${name} rejects ${scenario.label} with ${scenario.status} before any service-role or outbound call`, async () => {
      const { handler, calls } = endpoint(name, scenario.options);
      const response = await handler(post(body, scenario.authorization === undefined ? 'Bearer session' : scenario.authorization));
      assert.equal(response.status, scenario.status);
      assert.deepEqual(calls.service, [], 'no service-role operation');
      assert.deepEqual(calls.fetch, [], 'no outbound request');
    });
  }

  test(`${name} lets the site owner through, checking access with the caller's own token`, async () => {
    const { handler, calls } = endpoint(name);
    const response = await handler(post(body));
    assert.deepEqual(calls.getUserTokens, ['session']);
    assert.equal(calls.siteLookups, 1);
    assert.ok(calls.userAuthHeaders.includes('Bearer session'));
    assert.ok(![401, 403].includes(response.status), `owner got ${response.status}`);
  });
}

test('site functions reject a siteId that is not a UUID before the site lookup', async () => {
  const { handler, calls } = endpoint('ga4-ai-traffic');
  const response = await handler(post({ siteId: "x' or 1=1", startDate: '2026-01-01', endDate: '2026-01-31' }));
  assert.equal(response.status, 400);
  assert.equal(calls.siteLookups, 0);
  assert.deepEqual(calls.fetch, []);
});

test('sitekit-sync never writes the Google API key to the database', () => {
  const src = readFileSync(new URL('../../supabase/functions/sitekit-sync/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /sitekit_api_key\s*:/);
  assert.doesNotMatch(src, /Encrypted storage/);
});

// --- send-export-email: not an open relay ---------------------------------------------------------

const exportPath = `${ownerId}/overview/1764800000000.csv`;
const resendOk = () => new Response('{"id":"e1"}', { status: 200 });
const sendEnv = { RESEND_API_KEY: 're_test' };
const signed = { 'storage:exports.createSignedUrl': { data: { signedUrl: 'https://example.invalid/storage/v1/object/sign/exports/x?token=t' }, error: null } };

test('send-export-email rejects an invalid session with 401 and sends nothing', async () => {
  const { handler, calls } = endpoint('send-export-email', { validUser: false, env: sendEnv, results: signed, fetchResponse: resendOk });
  const response = await handler(post({ path: exportPath, email: 'victim@example.test' }));
  assert.equal(response.status, 401);
  assert.deepEqual(calls.service, []);
  assert.deepEqual(calls.fetch, []);
});

test('send-export-email ignores a client-supplied recipient and link and mails the signed-in user', async () => {
  const { handler, calls } = endpoint('send-export-email', { env: sendEnv, results: signed, fetchResponse: resendOk });
  const response = await handler(post({
    path: exportPath, rowCount: 42,
    email: 'victim@example.test', to: 'victim@example.test',
    downloadUrl: 'https://evil.example/phish', reportType: '<script>alert(1)</script>',
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { sent: true });
  assert.equal(calls.fetch.length, 1);
  assert.equal(calls.fetch[0].url, 'https://api.resend.com/emails');
  const sent = JSON.parse(calls.fetch[0].init.body);
  assert.deepEqual(sent.to, ['owner@example.test']);
  assert.doesNotMatch(calls.fetch[0].init.body, /victim@|evil\.example|<script>/);
  assert.match(sent.html, /example\.invalid\/storage\/v1\/object\/sign\/exports/);
  assert.ok(calls.service.includes('storage:exports.createSignedUrl'), 'the link is signed server-side');
});

test("send-export-email refuses an object outside the caller's own folder", async () => {
  for (const path of [`${otherId}/overview/1764800000000.csv`, '../secrets.csv', `${ownerId}/x/../../y.csv`, 'https://evil.example/a.csv']) {
    const { handler, calls } = endpoint('send-export-email', { env: sendEnv, results: signed, fetchResponse: resendOk });
    const response = await handler(post({ path }));
    assert.equal(response.status, 400, path);
    assert.deepEqual(calls.fetch, [], path);
    assert.ok(!calls.service.includes('storage:exports.createSignedUrl'), path);
  }
});

test('send-export-email is rate limited per user', async () => {
  const { handler, calls } = endpoint('send-export-email', {
    env: sendEnv, results: { ...signed, 'rpc:check_rate_limit': { data: false, error: null } }, fetchResponse: resendOk,
  });
  const response = await handler(post({ path: exportPath }));
  assert.equal(response.status, 429);
  assert.deepEqual(calls.fetch, []);
});

test('send-export-email reports email_not_configured without RESEND_API_KEY', async () => {
  const { handler, calls } = endpoint('send-export-email', { results: signed, fetchResponse: resendOk });
  const response = await handler(post({ path: exportPath }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { sent: false, reason: 'email_not_configured' });
  assert.deepEqual(calls.fetch, []);
});
