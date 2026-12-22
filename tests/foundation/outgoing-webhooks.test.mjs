// Outgoing webhooks: signed server-side delivery with SSRF checks, sealed secrets, no browser writes,
// no visitor data in payloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import {
  signWebhook, postWebhook, webhookUrlProblem, newWebhookSecret, webhookEnvelope, WEBHOOK_EVENTS,
} from '../../supabase/functions/_shared/webhook-send.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const publicDns = async () => ['93.184.215.14'];
const okFetch = (status = 200, seen = {}) => async (url, init) => {
  Object.assign(seen, { url, init });
  return new Response(status === 204 ? null : 'receiver body', { status });
};

test('signature is t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">', async () => {
  const sig = await signWebhook('whsec_test', 1700000000, '{"a":1}');
  const expected = createHmac('sha256', 'whsec_test').update('1700000000.{"a":1}').digest('hex');
  assert.equal(sig, `t=1700000000,v1=${expected}`);
});

test('secrets are whsec_ + 32 random bytes in base64url', () => {
  const a = newWebhookSecret();
  assert.match(a, /^whsec_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, newWebhookSecret());
});

test('URL rules: https only, no credentials, ≤ 2048 chars', () => {
  assert.equal(webhookUrlProblem('https://example.com/hook'), null);
  assert.equal(webhookUrlProblem('http://example.com/hook'), 'https_only');
  assert.equal(webhookUrlProblem('https://u:p@example.com/'), 'invalid_url');
  assert.equal(webhookUrlProblem('https://example.com/' + 'a'.repeat(2048)), 'invalid_url');
  assert.equal(webhookUrlProblem('not a url'), 'invalid_url');
});

test('delivers with signature, event header and manual redirects; body is not returned', async () => {
  const seen = {};
  const body = JSON.stringify(webhookEnvelope('test', 'site-1', { message: 'x' }, 'id-1', '2026-12-22T00:00:00Z'));
  const r = await postWebhook('https://example.com/hook', 'whsec_x', 'test', body,
    { fetchImpl: okFetch(204, seen), resolve: publicDns, now: () => 1700000000000 });
  assert.deepEqual(r, { status: 'success', httpStatus: 204, error: null });
  assert.equal(seen.init.redirect, 'manual');
  assert.equal(seen.init.headers['X-CortIQ-Event'], 'test');
  assert.equal(seen.init.headers['X-CortIQ-Signature'], await signWebhook('whsec_x', 1700000000, body));
  assert.ok(!('body' in r) && !('responseBody' in r));
});

test('blocks private hosts before and after the request', async () => {
  let called = false;
  const r1 = await postWebhook('https://10.0.0.1/hook', 's', 'test', '{}', { fetchImpl: async () => { called = true; }, resolve: publicDns });
  assert.equal(r1.error, 'blocked_host');
  assert.equal(called, false);

  const r2 = await postWebhook('https://internal.example/', 's', 'test', '{}',
    { fetchImpl: okFetch(), resolve: async (_h, t) => (t === 'A' ? ['192.168.1.1'] : []) });
  assert.equal(r2.error, 'blocked_host');

  // DNS rebinding: public at the check, private after the request.
  let n = 0;
  const flip = async (_h, t) => (t === 'A' ? [n++ === 0 ? '93.184.215.14' : '127.0.0.1'] : []);
  const r3 = await postWebhook('https://rebind.example/', 's', 'test', '{}', { fetchImpl: okFetch(), resolve: flip });
  assert.equal(r3.status, 'failed');
  assert.equal(r3.error, 'blocked_host');
});

test('http is refused, redirects are not followed, errors and timeouts are codes', async () => {
  assert.equal((await postWebhook('http://example.com/', 's', 'test', '{}', { fetchImpl: okFetch(), resolve: publicDns })).error, 'https_only');
  const redirect = await postWebhook('https://example.com/', 's', 'test', '{}', { fetchImpl: okFetch(302), resolve: publicDns });
  assert.deepEqual(redirect, { status: 'failed', httpStatus: 302, error: 'redirect_not_followed' });
  assert.equal((await postWebhook('https://example.com/', 's', 'test', '{}', { fetchImpl: okFetch(500), resolve: publicDns })).error, 'http_error');
  const slow = (_u, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const t = await postWebhook('https://example.com/', 's', 'test', '{}', { fetchImpl: slow, resolve: publicDns, timeoutMs: 20 });
  assert.equal(t.error, 'timeout');
  const net = await postWebhook('https://example.com/', 's', 'test', '{}', { fetchImpl: async () => { throw new TypeError('fetch failed'); }, resolve: publicDns });
  assert.equal(net.error, 'network_error');
});

test('migration seals secrets, blocks browser writes and drops stored response bodies', () => {
  const sql = read('supabase/migrations/20261231200036_outgoing_webhooks.sql');
  assert.match(sql, /REVOKE ALL ON public\.webhook_secrets FROM anon, authenticated/);
  assert.match(sql, /AS RESTRICTIVE FOR INSERT TO anon, authenticated\s+WITH CHECK \(channel <> 'webhook'\)/);
  assert.match(sql, /AS RESTRICTIVE FOR UPDATE TO anon, authenticated/);
  assert.match(sql, /SET config = config - 'secret'/);
  assert.match(sql, /SET response_body = NULL/);
  assert.match(read('supabase/functions/_shared/sealed-secret.ts'), /'outgoing-webhook-secret'/);
});

test('the browser never writes webhook rows, signs or holds a stored secret', () => {
  const ui = read('src/components/dashboard/WebhookManager.tsx');
  assert.doesNotMatch(ui, /from\(['"]notification_channels['"]\)/);
  assert.doesNotMatch(ui, /crypto\.subtle|config\.secret|fetch\(/);
  assert.match(ui, /functions\.invoke\('webhooks'/);
  assert.match(read('src/components/dashboard/DashboardTabs.tsx'), /<WebhookManager selectedSite=\{selectedSite\} \/>/);
  const fn = read('supabase/functions/webhooks/index.ts');
  assert.match(fn, /site\.user_id !== user\.id/);
  assert.doesNotMatch(fn, /response_body/);
});

test('payloads carry no visitor identifiers and response bodies are never stored', () => {
  const notify = read('supabase/functions/_shared/notify.ts');
  const fnBody = notify.slice(notify.indexOf('export function webhookData'));
  const webhookData = fnBody.slice(0, fnBody.indexOf('\n}\n') + 2);
  assert.ok(webhookData.length > 0);
  assert.doesNotMatch(webhookData, /ip_anon|ip_address|referrer|user_agent|token_hash/);
  assert.doesNotMatch(notify, /response_body/);
  assert.doesNotMatch(read('supabase/functions/_shared/webhook-dispatch.ts'), /response_body|\.text\(\)/);
  assert.deepEqual(Object.keys(WEBHOOK_EVENTS).sort(),
    ['canary.hit', 'test', 'uptime.down', 'uptime.resolved', 'uptime.snippet_missing']);
});
