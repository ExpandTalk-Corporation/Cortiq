// tests/foundation/session-events-ingest.test.mjs
// track-event writes one session_events row per funnel-relevant event, in the background, only when the parent
// write succeeded and the request was not dropped (spec docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4, §6B).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { sessionEventFrom } from '../../supabase/functions/_shared/session-events.ts';
import { resetPolicyCache } from '../../supabase/functions/_shared/jurisdiction-edge.ts';

const SITE = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-16T10:00:00Z');
const tighten = (t) => ({ profile: null, tighten: t, exceptions: [], testSite: false });

// ---------- pure mapping ----------
test('sessionEventFrom maps page views, clicks, conversions and form sessions', () => {
  assert.deepEqual(sessionEventFrom({ event_type: 'view', content_type: 'page', timestamp: NOW,
    metadata: { url: 'https://shop.example/checkout/?email=a@b.se', session_scope: 'tab', props: { plan: 'pro', gclid: 'x' } } }, NOW),
    { name: 'page_view', pagePath: '/checkout', props: { plan: 'pro' }, at: new Date(NOW).toISOString(), scope: 'tab' });
  assert.equal(sessionEventFrom({ event_type: 'click', metadata: { url: '/p' } }, NOW).name, 'click');
  assert.deepEqual(sessionEventFrom({ event_type: 'conversion', metadata: { url: '/thanks', conversion_type: 'form_submit' } }, NOW).props,
    { conversion_type: 'form_submit' });
  assert.deepEqual(sessionEventFrom({ event_type: 'form_session', metadata: { status: 'completed', form_id: 'contact', url: '/c' } }, NOW),
    { name: 'form_submit', pagePath: '/c', props: { form_id: 'contact' }, at: new Date(NOW).toISOString(), scope: null });
  assert.equal(sessionEventFrom({ event_type: 'form_session', metadata: { status: 'abandoned', form_id: 'contact' } }, NOW).name, 'form_abandon');
});

test('sessionEventFrom skips other event types and odd input', () => {
  for (const t of ['heatmap', 'content', 'interaction', 'submission', 'nope', undefined]) {
    assert.equal(sessionEventFrom({ event_type: t, metadata: {} }, NOW), null, String(t));
  }
  assert.equal(sessionEventFrom({ event_type: 'view', content_type: 'image', metadata: {} }, NOW), null, 'only page views');
  assert.equal(sessionEventFrom({ event_type: 'form_session', metadata: { status: 'started', form_id: 'f' } }, NOW), null);
});

test('rejected props still write the event, with empty props; bad scope is null', () => {
  const ev = sessionEventFrom({ event_type: 'view', content_type: 'page', metadata: { url: '/', props: { nested: { a: 1 } }, session_scope: 'window' } }, NOW);
  assert.deepEqual([ev.props, ev.scope], [{}, null]);
});

test('sessionEventFrom: a valid client timestamp is kept, with no clamp', () => {
  // Revised ruling F3: `at` uses the same clock as tracking_sessions (ingest_pageview's
  // p_viewed_at, touch_tracking_session), so the session lookup in record_session_event
  // (started_at/last_activity) is never missed because the two clocks disagree.
  const past = sessionEventFrom({ event_type: 'click', metadata: { url: '/p' }, timestamp: NOW - 60_000 }, NOW);
  assert.equal(past.at, new Date(NOW - 60_000).toISOString());
  // No ±5 min clamp: a clamp would desync this event's `at` from the session row's own clock.
  const future = sessionEventFrom({ event_type: 'click', metadata: { url: '/p' }, timestamp: NOW + 10 * 60_000 }, NOW);
  assert.equal(future.at, new Date(NOW + 10 * 60_000).toISOString());
});

test('sessionEventFrom: a missing or invalid client timestamp falls back to server time', () => {
  const bad = sessionEventFrom({ event_type: 'click', metadata: { url: '/p' }, timestamp: 'soon' }, NOW);
  assert.equal(bad.at, new Date(NOW).toISOString());
  const missing = sessionEventFrom({ event_type: 'click', metadata: { url: '/p' } }, NOW);
  assert.equal(missing.at, new Date(NOW).toISOString());
});

// ---------- track-event wiring ----------
const COMPANY = { id: 'c-1', is_active: true, consent_settings: {} };
function db({ policy = null, insertError = null, holdRecord = null, formSessionError = null } = {}) {
  const rpcCalls = [];
  const m = mockDatabase((op) => {
    if (op.table === 'companies') return { data: COMPANY, error: null };
    if (op.table === 'sites') return { data: { id: SITE, user_id: 'c-1', is_active: true }, error: null };
    if (op.table === 'cookie_consents') return { data: null, error: null };
    if (op.table === 'tracking_events' && op.type === 'insert') return insertError ? { data: null, error: insertError } : { data: { id: 'ev-1' }, error: null };
    return { data: null, error: null, count: 0 };
  }, async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === 'get_site_jurisdiction') return { data: policy, error: null };
    if (name === 'resolve_site_by_domain') return { data: SITE, error: null };
    if (name === 'record_session_event') { if (holdRecord) await holdRecord; return { data: 1, error: null }; }
    if (name === 'record_form_session') return formSessionError ? { data: null, error: formSessionError } : { data: 1, error: null };
    return { data: null, error: null };
  });
  return { ...m, rpcCalls };
}
const recorded = (d) => d.rpcCalls.filter((c) => c.name === 'record_session_event').map((c) => c.args);
const post = (body) => new Request('https://fn.test/track-event', {
  method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer acct_' + 'b'.repeat(32) },
  body: JSON.stringify({ company_id: 'c-1', site_id: SITE, content_id: '/x', platform: 'web', ...body }) });
const view = (extra = {}) => post({ event_type: 'view', content_type: 'page', session_id: 's-1',
  metadata: { url: 'https://shop.example/checkout', session_scope: 'tab' }, ...extra });

test('track-event: a page view writes one page_view after the pageview bridge', async () => {
  resetPolicyCache();
  const d = db();
  const res = await loadEdge('track-event', d.client)(view());
  assert.equal(res.status, 200);
  const [a] = recorded(d);
  assert.deepEqual([a.p_site_id, a.p_session, a.p_event_name, a.p_page_path, a.p_session_scope, a.p_props],
    [SITE, 's-1', 'page_view', '/checkout', 'tab', {}]);
  const names = d.rpcCalls.map((c) => c.name);
  assert.ok(names.indexOf('ingest_pageview') < names.indexOf('record_session_event'), 'session row exists first');
});

test('track-event: form_session completed writes form_submit with the form id', async () => {
  resetPolicyCache();
  const d = db();
  await loadEdge('track-event', d.client)(post({ event_type: 'form_session', content_type: 'form', session_id: 's-1',
    metadata: { status: 'completed', form_id: 'contact', fields: [], url: 'https://shop.example/contact' } }));
  assert.deepEqual(recorded(d).map((a) => [a.p_event_name, a.p_props]), [['form_submit', { form_id: 'contact' }]]);
});

test('track-event: customer Off or no session id writes nothing', async () => {
  resetPolicyCache();
  const off = db({ policy: tighten({ statistics: 'off' }) });
  await loadEdge('track-event', off.client)(view());
  assert.equal(recorded(off).length, 0, 'Off');
  resetPolicyCache();
  const anon = db();
  await loadEdge('track-event', anon.client)(view({ session_id: undefined }));
  assert.equal(recorded(anon).length, 0, 'no session id = no consent');
});

test('track-event: a failed parent write writes nothing', async () => {
  resetPolicyCache();
  const d = db({ insertError: { message: 'boom' } });
  const res = await loadEdge('track-event', d.client)(view());
  assert.equal(res.status, 500);
  assert.equal(recorded(d).length, 0);
});

const formSession = (extra = {}) => post({ event_type: 'form_session', content_type: 'form', session_id: 's-1',
  metadata: { status: 'completed', form_id: 'contact', fields: [], url: 'https://shop.example/contact' }, ...extra });

test('track-event: form_session completed with customer Off writes nothing', async () => {
  resetPolicyCache();
  const d = db({ policy: tighten({ statistics: 'off' }) });
  const res = await loadEdge('track-event', d.client)(formSession());
  assert.deepEqual(await res.json(), { success: true, skipped: 'jurisdiction' });
  assert.equal(recorded(d).length, 0);
});

test('track-event: form_session completed where record_form_session errors writes nothing', async () => {
  resetPolicyCache();
  const d = db({ formSessionError: { message: 'db down' } });
  const res = await loadEdge('track-event', d.client)(formSession());
  assert.equal(res.status, 500);
  assert.equal(recorded(d).length, 0);
});

const conversion = (extra = {}) => post({ event_type: 'conversion', content_type: 'form', session_id: 's-1',
  metadata: { url: 'https://shop.example/thanks', conversion_type: 'form_submit' }, ...extra });

test('track-event: a conversion with customer Off writes nothing', async () => {
  resetPolicyCache();
  const d = db({ policy: tighten({ statistics: 'off' }) });
  const res = await loadEdge('track-event', d.client)(conversion());
  assert.deepEqual(await res.json(), { success: true, skipped: 'jurisdiction' });
  assert.equal(recorded(d).length, 0);
});

test('track-event: a SentriSK conversion writes exactly one conversion event', async () => {
  resetPolicyCache();
  const d = db();
  await loadEdge('track-event', d.client)(post({ event_type: 'conversion', content_type: 'form', session_id: 's-1',
    metadata: { form_provider: 'sentrisk', form_id: 'sentrisk_abc123' } }));
  const writes = recorded(d);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].p_event_name, 'conversion');
});

test('track-event: heatmap points are not session events', async () => {
  resetPolicyCache();
  const d = db();
  await loadEdge('track-event', d.client)(post({ event_type: 'heatmap', content_type: 'page', session_id: 's-1',
    metadata: { url: 'https://shop.example/', interaction_type: 'click', x: 1, y: 1, viewport_width: 100, viewport_height: 100 } }));
  assert.equal(recorded(d).length, 0);
});

test('track-event: a slow session-event write never holds the response', { timeout: 5000 }, async () => {
  resetPolicyCache();
  let release;
  const hold = new Promise((r) => { release = r; });
  const d = db({ holdRecord: hold });
  const handler = loadEdge('track-event', d.client, { flushWaitUntil: false });
  const res = await handler(view());
  assert.equal(res.status, 200, 'answered while the write is still pending');
  release();
  await Promise.all(handler.waitUntilWork);
  assert.equal(recorded(d).length, 1);
});
