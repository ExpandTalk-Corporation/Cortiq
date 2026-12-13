// Spec 2026-12-12 §2.1, §4.2, §5: synthetic runs → classes, evidence, levels; public view never shows sensitivity.
// Fixtures are invented (clinic.example, shop.example), never a customer site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessPage, riskPageFrom, maxLevel, publicView } from '../../supabase/functions/_shared/privacy-intel/observation-classes.ts';
import { eventSensitivity } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';

const req = (url) => ({ url, type: 'xhr' });
const META_TR = 'https://www.facebook.com/tr/?id=1&ev=PageView&dl=~&rl=~&fbp=~';
const GA4_HIT = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST123456&cid=~&dl=~&dt=~';
const UNKNOWN = 'https://cdn.unknown-widget.example/w.js';
const CMP = 'https://consent.cookiebot.com/uc.js';
const CORTIQ = 'https://abc.supabase.co/functions/v1/track-event';
const clinic = { siteHost: 'www.clinic.example', preset: null };
const page = (path, states, extra = {}) => ({ path, states, ...extra });
const state = (s, urls, more = {}) => ({ state: s, requests: urls.map(req), cookies: [], ...more });
const find = (r, cls, host) => r.observations.filter((o) => o.cls === cls && (!host || o.evidence.host === host));

test('clinic page: Meta pixel with dl before consent is tracking (4) and a sensitive transfer (5, unconfirmed)', () => {
  const r = assessPage(page('/fertilitet/ivf/', [state('none', [META_TR])]), clinic);
  assert.equal(r.sensitivity.level, 'suggested');
  const [t] = find(r, 'tracking_before_consent');
  assert.equal(t.assessment.level, 4);
  assert.equal(t.evidence.identifier, 'param:fbp');
  const [s] = find(r, 'sensitive_transfer');
  assert.equal(s.assessment.level, 5);
  assert.equal(s.assessment.confirmed, false);
  assert.deepEqual(s.evidence.pageParams, ['dl', 'rl']);
  assert.equal(s.evidence.category, 'health');
  assert.equal(s.role, 'own_purposes');
  assert.equal(maxLevel(r.observations), 5);
});

test('after accept the sensitive transfer stays at level 5; no before-consent classes', () => {
  const r = assessPage(page('/fertilitet/ivf/', [state('accept', [META_TR, GA4_HIT])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.assessment.level]).sort(),
    [['sensitive_transfer', 5], ['sensitive_transfer', 5]]);
});

test('GA4 hit: unknown role counts as own purposes; identifier from cid', () => {
  const r = assessPage(page('/ivf/', [state('reject', [GA4_HIT])]), clinic);
  assert.equal(find(r, 'sensitive_transfer')[0].role, null);
  assert.equal(find(r, 'sensitive_transfer')[0].assessment.level, 5);
  assert.equal(find(r, 'tracking_before_consent')[0].evidence.identifier, 'param:cid');
});

test('industry preset confirms the level', () => {
  const r = assessPage(page('/kontakt/', [state('none', [META_TR])]), { ...clinic, preset: 'health' });
  assert.equal(find(r, 'sensitive_transfer')[0].assessment.confirmed, true);
});

test('unknown vendor: request before consent (3) and cannot determine on a sensitive page', () => {
  const r = assessPage(page('/ivf/', [state('none', [UNKNOWN])]), clinic);
  assert.equal(find(r, 'request_before_consent')[0].assessment.level, 3);
  assert.equal(find(r, 'sensitive_transfer').length, 0);
  assert.deepEqual(r.undetermined, [{ state: 'none', host: 'cdn.unknown-widget.example', vendorId: null }]);
});

test('a vendor with known pageParams but none in the request is neither leaked nor undetermined', () => {
  const r = assessPage(page('/ivf/', [state('accept', ['https://www.facebook.com/tr/?id=1&ev=PageView'])]), clinic);
  assert.equal(find(r, 'sensitive_transfer').length, 0);
  assert.deepEqual(r.undetermined, []);
});

test('full-URL referrer policy: processor without identifier gives level 3', () => {
  const r = assessPage(page('/ivf/', [state('accept', [CORTIQ])], { referrerPolicy: 'unsafe-url' }), clinic);
  const [s] = find(r, 'sensitive_transfer');
  assert.equal(s.evidence.referrer, true);
  assert.equal(s.role, 'processor');
  assert.equal(s.assessment.level, 3);
  assert.equal(assessPage(page('/ivf/', [state('accept', [CORTIQ])], { referrerPolicy: 'strict-origin-when-cross-origin' }), clinic)
    .observations.length, 0);
});

test('processor with a vendor cookie in the same state gives level 4', () => {
  const r = assessPage(page('/ivf/', [state('accept', [CORTIQ], { cookies: [{ name: 'cortiq_session', domain: 'www.clinic.example' }] })],
    { referrerPolicy: 'no-referrer-when-downgrade' }), clinic);
  assert.equal(find(r, 'sensitive_transfer')[0].evidence.identifier, 'cookie:cortiq_session');
  assert.equal(find(r, 'sensitive_transfer')[0].assessment.level, 4);
});

test('non-sensitive shop page: no sensitive class, no undetermined', () => {
  const r = assessPage(page('/soffor/', [state('none', [META_TR, UNKNOWN])]), { siteHost: 'shop.example', preset: null });
  assert.equal(find(r, 'sensitive_transfer').length, 0);
  assert.deepEqual(r.undetermined, []);
  assert.equal(maxLevel(r.observations), 4);
});

test('CMP requests and first-party hosts (www, apex, subdomain) are not observations', () => {
  const r = assessPage(page('/', [state('none', [CMP, 'https://clinic.example/a.js', 'https://cdn.clinic.example/b.js', 'https://www.clinic.example/c'])]),
    clinic);
  assert.deepEqual(r.observations, []);
});

test('unparseable and non-http URLs are skipped', () => {
  const r = assessPage(page('/ivf/', [state('none', ['', '/relative.js', 'data:text/plain,x', 'blob:https://x/1', 'not a url'])]), clinic);
  assert.deepEqual([r.observations, r.undetermined], [[], []]);
});

test('one observation per class and host per state; tracking replaces request on the same host', () => {
  // /plugins/ on www.facebook.com is facebook-embed (preferences) → plain request; /tr on the same host is tracking.
  const r = assessPage(page('/', [state('none', [
    'https://www.facebook.com/plugins/like.php', META_TR, META_TR, UNKNOWN, UNKNOWN])]), clinic);
  assert.equal(find(r, 'tracking_before_consent', 'www.facebook.com').length, 1);
  assert.equal(find(r, 'request_before_consent', 'www.facebook.com').length, 0);
  assert.equal(find(r, 'request_before_consent', 'cdn.unknown-widget.example').length, 1);
});

test('measurement endpoint without identifier is tracking; a script load is a request', () => {
  const r = assessPage(page('/', [state('none', [
    'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST123456',
    'https://www.googletagmanager.com/gtag/js?id=G-TEST123456'])]), clinic);
  assert.equal(find(r, 'tracking_before_consent', 'region1.google-analytics.com')[0].hasIdentifier, false);
  assert.equal(find(r, 'request_before_consent', 'www.googletagmanager.com').length, 1);
});

test('preexisting third-party cookies and unknown identifiers (probe verdicts)', () => {
  const r = assessPage(page('/', [state('none', [], {
    preexistingCookies: [{ name: 'abc', domain: '.tracker.example' }, { name: 'own', domain: '.clinic.example' }],
    identifiers: [
      { name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
      { name: '_ga', domain: '.clinic.example', kind: 'cookie', longLived: true, highEntropy: true },
      { name: 'theme', domain: null, kind: 'local_storage', longLived: true, highEntropy: false },
    ],
  })]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.name, o.evidence.host, o.assessment.level]), [
    ['preexisting_cookie', 'abc', 'tracker.example', 1],
    ['unknown_identifier', 'xid', 'www.clinic.example', 2],
  ]);
});

test('evidence never carries query values', () => {
  const r = assessPage(page('/ivf/', [state('none', ['https://www.facebook.com/tr/?id=1&dl=https%3A%2F%2Fwww.clinic.example%2Fivf%2F'])]), clinic);
  assert.doesNotMatch(JSON.stringify(r.observations), /clinic\.example%2F|https%3A/);
  assert.equal(find(r, 'sensitive_transfer')[0].evidence.endpoint, '/tr/');
});

test('public view: levels 1–4 only, no sensitivity, term or category', () => {
  // Neutral path + preset: the sensitive axis comes from the preset, so any leak must come from a sensitivity field.
  const r = assessPage(page('/', [state('none', [META_TR, UNKNOWN])]), { ...clinic, preset: 'health' });
  assert.ok(r.observations.some((o) => o.cls === 'sensitive_transfer'));
  const pub = publicView(r);
  assert.ok(pub.length > 0);
  assert.ok(pub.every((o) => o.level <= 4));
  const text = JSON.stringify(pub);
  for (const banned of ['sensitive', 'category', 'term', 'health', 'fertilitet', 'ivf', 'undetermined']) {
    assert.ok(!text.includes(banned), banned);
  }
});

test('I-2: publicView caps an overlong identifier name and endpoint (defence in depth)', () => {
  const r = assessPage(page('/', [state('none', [], {
    identifiers: [{ name: 'x'.repeat(300), domain: null, kind: 'local_storage', longLived: true, highEntropy: true }],
  })]), clinic);
  const pub = publicView(r);
  const unknown = pub.find((o) => o.cls === 'unknown_identifier');
  assert.equal(unknown.name.length, 100);
});

test('I-1: sensitive_transfer level on one host is order-independent (max wins)', () => {
  // cdn.jsdelivr.net serves two scripts: a known processor (cortiq.js, no identifier) and an
  // unrecognised one (unknown-widget/w.js, role unknown -> own_purposes). unsafe-url referrer makes
  // both qualify via fullReferrer. The dedup key is state+host only, so whichever is seen first used
  // to "win" and lock in its level; the merged result must always be the max achievable (5), either order.
  const CORTIQ_JS = 'https://cdn.jsdelivr.net/npm/cortiq-widget@1/cortiq.js';
  const WIDGET_JS = 'https://cdn.jsdelivr.net/npm/unknown-widget@1/w.js';
  const forward = assessPage(page('/ivf/', [state('accept', [CORTIQ_JS, WIDGET_JS])], { referrerPolicy: 'unsafe-url' }), clinic);
  const reverse = assessPage(page('/ivf/', [state('accept', [WIDGET_JS, CORTIQ_JS])], { referrerPolicy: 'unsafe-url' }), clinic);
  assert.equal(find(forward, 'sensitive_transfer', 'cdn.jsdelivr.net').length, 1);
  assert.equal(find(reverse, 'sensitive_transfer', 'cdn.jsdelivr.net').length, 1);
  assert.equal(find(forward, 'sensitive_transfer', 'cdn.jsdelivr.net')[0].assessment.level, 5);
  assert.equal(find(reverse, 'sensitive_transfer', 'cdn.jsdelivr.net')[0].assessment.level, 5);
});

test('I-1: a processor host gets the highest level from any of its requests (identifier merges up)', () => {
  // Two processor (CortIQ) requests to the same host in the same state: only the second carries an
  // identifying query parameter. The merged observation must be level 4 (processor + identifier), not
  // 3, in either request order.
  const NO_ID = 'https://abc.supabase.co/functions/v1/track-event?x=1';
  const WITH_ID = 'https://abc.supabase.co/functions/v1/track-navigation?cid=abc123';
  const forward = assessPage(page('/ivf/', [state('accept', [NO_ID, WITH_ID])], { referrerPolicy: 'unsafe-url' }), clinic);
  const reverse = assessPage(page('/ivf/', [state('accept', [WITH_ID, NO_ID])], { referrerPolicy: 'unsafe-url' }), clinic);
  assert.equal(find(forward, 'sensitive_transfer', 'abc.supabase.co').length, 1);
  assert.equal(find(forward, 'sensitive_transfer', 'abc.supabase.co')[0].assessment.level, 4);
  assert.equal(find(reverse, 'sensitive_transfer', 'abc.supabase.co')[0].assessment.level, 4);
});

test('M-1: a host with both a sensitive transfer and an undetermined request in the same state is not double-listed', () => {
  // www.facebook.com serves an embed (facebook-embed: preferences, no pageParams -> "cannot determine")
  // and the Meta pixel (dl/rl leak -> sensitive_transfer) on the same sensitive page and state.
  const EMBED = 'https://www.facebook.com/plugins/like.php?href=x';
  const r = assessPage(page('/ivf/', [state('none', [EMBED, META_TR])]), clinic);
  assert.equal(find(r, 'sensitive_transfer', 'www.facebook.com').length, 1);
  assert.deepEqual(r.undetermined.filter((u) => u.host === 'www.facebook.com' && u.state === 'none'), []);
});

test('riskPageFrom: no browser result or failed states give nothing', () => {
  assert.equal(riskPageFrom({ path: '/', legacy: false, fetch: null, browser: null, failed: 'timeout' }), null);
  const p = riskPageFrom({ path: '/ivf/', legacy: false, fetch: null, failed: null, browser: { url: 'https://www.clinic.example/ivf/', cmp: null, forms: [],
    states: [
      { state: 'none', requests: [req(META_TR)], cookies: [], error: null, challenge: false },
      { state: 'reject', requests: [req(META_TR)], cookies: [], error: 'timeout', challenge: false },
      { state: 'accept', requests: [req(META_TR)], cookies: [], error: null, challenge: true },
    ] } });
  assert.deepEqual(p.states.map((s) => s.state), ['none']);
  assert.deepEqual(assessPage({ path: '/', states: [] }, clinic).observations, []);
});

// ── phase 2: probe fields, partial consent states (M-2), server-side GA4 (M-3) ────────────

test('riskPageFrom passes page meta and identifier verdicts from the probe', () => {
  const ids = [{ name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true }];
  const p = riskPageFrom({ path: '/ivf/', legacy: false, fetch: null, failed: null, browser: {
    url: 'https://www.clinic.example/ivf/', cmp: null, forms: [],
    pageMeta: { title: 'IVF', h1: 'Fertility', lang: 'sv', referrerPolicy: 'unsafe-url' },
    states: [{ state: 'none', requests: [], cookies: [], identifiers: ids, error: null, challenge: false }] } });
  assert.deepEqual([p.title, p.h1, p.lang, p.referrerPolicy], ['IVF', 'Fertility', 'sv', 'unsafe-url']);
  assert.deepEqual(p.states[0].identifiers, ids);
  const old = riskPageFrom({ path: '/', legacy: false, fetch: null, failed: null, browser: { url: 'https://www.clinic.example/', cmp: null, forms: [],
    states: [{ state: 'none', requests: [], cookies: [], error: null, challenge: false }] } });
  assert.equal('title' in old, false, 'absent = not measured');
  assert.equal('identifiers' in old.states[0], false);
});

test('M-2: in "Statistics only" a marketing tool is tracking without consent; analytics and unknown vendors are not', () => {
  const r = assessPage(page('/', [state('analytics_only', [META_TR, GA4_HIT, UNKNOWN])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.host, o.state]),
    [['tracking_before_consent', 'www.facebook.com', 'analytics_only']]);
  assert.equal(r.observations[0].assessment.level, 4);
});

test('M-2: in "Marketing only" an analytics tool is tracking without consent', () => {
  const r = assessPage(page('/', [state('marketing_only', [META_TR, GA4_HIT])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.host]),
    [['tracking_before_consent', 'region1.google-analytics.com']]);
});

test('M-3: a GA4 hit through server-side tagging on the own domain is GA4 tracking before consent', () => {
  const r = assessPage(page('/', [state('none', [
    'https://sgtm.clinic.example/g/collect?v=2&tid=G-TEST123456&cid=~',
    'https://www.clinic.example/g/collect?v=2&cid=~',
    'https://clinic.example/collect?tid=G-TEST123456'])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.host, o.evidence.vendorId, o.evidence.identifier]),
    [['tracking_before_consent', 'sgtm.clinic.example', 'ga4', 'param:cid']]);
});

test('rules version is bumped for the M-2/M-3 rule changes', () => {
  const r = assessPage(page('/', [state('none', [META_TR])]), clinic);
  assert.equal(r.observations[0].assessment.version, '2026.12.12-2');
});

// Phase 3: GA4 event-name flag (spec §4.2).
const GA4_EVENT = (en) => `https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234&cid=~&en=${en}&dl=~`;
const pageWith = (path, url, state = 'accept') => ({ path, states: [{ state, requests: [{ url }], cookies: [] }] });
const plain = { siteHost: 'www.shop.example', preset: null };

test('eventSensitivity: GA4 en with a strong term → hit with where=event; weak or unknown vendor → null', () => {
  const hit = eventSensitivity('ga4', new URLSearchParams('en=ivf_booking'));
  assert.equal(hit.category, 'health');
  assert.equal(hit.where, 'event');
  assert.equal(eventSensitivity('ga4', new URLSearchParams('en=health_quiz')), null, 'weak term only');
  assert.equal(eventSensitivity('ga4', new URLSearchParams('en=~')), null, 'masked value');
  assert.equal(eventSensitivity('meta', new URLSearchParams('ev=ivf_booking')), null, 'Meta ev not checked in phase 3');
  assert.equal(eventSensitivity(null, new URLSearchParams('en=ivf')), null);
});

test('assessPage: a sensitive GA4 event on a plain page → sensitive_transfer, eventName true, no term, never the value', () => {
  const r = assessPage(pageWith('/checkout', GA4_EVENT('ivf_booking')), plain);
  const st = r.observations.find((o) => o.cls === 'sensitive_transfer');
  assert.ok(st, 'event hit creates a sensitive_transfer');
  assert.equal(st.evidence.eventName, true);
  assert.equal(st.evidence.category, 'health');
  assert.equal(st.evidence.term, null);
  assert.equal(st.assessment.confirmed, false);
  assert.ok(!JSON.stringify(r).includes('ivf_booking'), 'the event name never reaches the result');
});

test('assessPage: event hit + rejected category for the path → no sensitive_transfer', () => {
  const r = assessPage(pageWith('/checkout', GA4_EVENT('ivf_booking')),
    { ...plain, decisions: [{ pattern: '/checkout', category: 'health', status: 'rejected' }] });
  assert.ok(!r.observations.some((o) => o.cls === 'sensitive_transfer'));
});

test('assessPage: event hit on a confirmed page → one merged row, confirmed, eventName true', () => {
  const r = assessPage(pageWith('/ivf', GA4_EVENT('ivf_booking')), { ...plain, preset: 'health' });
  const rows = r.observations.filter((o) => o.cls === 'sensitive_transfer');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].assessment.confirmed, true);
  assert.equal(rows[0].evidence.eventName, true);
});

test('publicView never carries eventName or sensitive_transfer', () => {
  const r = assessPage(pageWith('/checkout', GA4_EVENT('ivf_booking'), 'none'), plain);
  const pub = publicView(r);
  assert.ok(pub.every((o) => o.cls !== 'sensitive_transfer' && !('eventName' in o)));
});
