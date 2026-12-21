// UA probe in the AI Visibility audit (supabase/functions/_shared/geo/ua-probe.ts): a possible CDN/WAF block,
// never proof. Challenges, 401, 429, timeouts and 5xx are inconclusive; blocked needs a baseline that loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyProbe, runUaProbe, PROBE_USER_AGENTS, UA_PROBE_NOTE, PROBE_CONCURRENCY, UA_PROBE_VERSION } from '../../supabase/functions/_shared/geo/ua-probe.ts';
import { safeFetch } from '../../supabase/functions/_shared/safe-fetch.ts';
import { AI_BOT_REGISTRY, classifyBot, isCortiqProbe } from '../../supabase/functions/_shared/ai-bot-registry.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('classification: allowed, blocked and inconclusive', () => {
  assert.deepEqual(classifyProbe(200, '<html>ok</html>', true), { status: 'allowed', reason: 'loaded' });
  assert.deepEqual(classifyProbe(403, 'Forbidden', true), { status: 'blocked', reason: 'refused' });
  assert.deepEqual(classifyProbe(403, '<title>Attention Required! | Cloudflare</title> Sorry, you have been blocked', true), { status: 'blocked', reason: 'block_page' });
  assert.equal(classifyProbe(403, '<title>Just a moment...</title>', true).reason, 'challenge');
  assert.equal(classifyProbe(200, '<script src="https://challenges.cloudflare.com/x"></script>', true).status, 'inconclusive');
  for (const s of [401, 429]) assert.deepEqual(classifyProbe(s, '', true), { status: 'inconclusive', reason: 'auth_or_rate_limit' });
  assert.deepEqual(classifyProbe(503, '', true), { status: 'inconclusive', reason: 'server_error' });
  assert.deepEqual(classifyProbe(null, '', true), { status: 'inconclusive', reason: 'no_answer' });
  // Without a baseline that loaded, a refusal says nothing about AI bots in particular.
  assert.deepEqual(classifyProbe(403, 'Forbidden', false), { status: 'inconclusive', reason: 'baseline_failed' });
});

test('probe user agents are registry bots, carry the marker and are classified as that bot', async () => {
  const names = new Set(AI_BOT_REGISTRY.map((b) => b.name));
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(new Headers(init?.headers).get('User-Agent'));
    return new Response('<html>ok</html>', { status: 200 });
  };
  const probe = await runUaProbe('https://example.com/', Promise.resolve(200), (u, o) => safeFetch(u, { ...o, fetchImpl, resolve: async () => ['93.184.216.34'] }));
  assert.equal(probe.results.length, Object.keys(PROBE_USER_AGENTS).length);
  for (const r of probe.results) {
    assert.ok(names.has(r.bot), r.bot);
    assert.equal(r.status, 'allowed');
  }
  for (const ua of seen) {
    assert.ok(isCortiqProbe(ua), ua);
  }
  for (const [bot, ua] of Object.entries(PROBE_USER_AGENTS)) assert.equal(classifyBot(ua).botName, bot);
  assert.match(probe.note, /not proof/);
  assert.equal(UA_PROBE_NOTE, probe.note);
});

test('the probe never sends a burst: at most PROBE_CONCURRENCY requests in flight, starts spaced', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const starts = [];
  const fetchImpl = async () => {
    starts.push(Date.now());
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 30));
    inFlight--;
    return new Response('<html>ok</html>', { status: 200 });
  };
  const probe = await runUaProbe('https://example.com/', 200, (u, o) => safeFetch(u, { ...o, fetchImpl, resolve: async () => ['93.184.216.34'] }), { gapMs: 20 });
  assert.equal(probe.results.length, Object.keys(PROBE_USER_AGENTS).length);
  assert.ok(probe.results.every((r) => r.status === 'allowed'));
  assert.ok(maxInFlight <= PROBE_CONCURRENCY, `max in flight ${maxInFlight}`);
  // Starts are spaced by gapMs; timer jitter can shift one start, never shorten the whole span.
  const span = starts[starts.length - 1] - starts[0];
  assert.ok(span >= (starts.length - 1) * 20 - 5, `span ${span} ms`);
  assert.equal(PROBE_CONCURRENCY, 2);
  assert.ok(UA_PROBE_VERSION >= 2);
});

test('a failed baseline makes every refusal inconclusive', async () => {
  const fetchImpl = async () => new Response('Forbidden', { status: 403 });
  const probe = await runUaProbe('https://example.com/', 403, (u, o) => safeFetch(u, { ...o, fetchImpl, resolve: async () => ['93.184.216.34'] }));
  assert.ok(probe.results.every((r) => r.status === 'inconclusive' && r.reason === 'baseline_failed'));
});

test('CortIQ ingest drops its own probe', () => {
  assert.match(read('../../supabase/functions/server-hit/index.ts'), /isCortiqProbe\(ua\)\) \{ ignored\+\+; continue; \}/);
  assert.match(read('../../supabase/functions/cloudflare-ingest/index.ts'), /isCortiqProbe\(userAgent\)/);
});

test('copy never states the probe result as fact', () => {
  const src = read('../../supabase/functions/geo-analyze/index.ts');
  const rec = src.slice(src.indexOf("key: 'ua_probe_blocked'"), src.indexOf("key: 'ua_probe_blocked'") + 900);
  assert.match(rec, /Possible CDN\/WAF block/);
  assert.match(rec, /imitated user agents/);
});
