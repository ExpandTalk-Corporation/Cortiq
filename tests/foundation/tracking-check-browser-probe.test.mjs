import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProbeSource, requestOrigin, pickConsentButton, inPageCollect, cmpSignal, consentSignal,
  inPageDetectCmp, inPageApplyAdapter, inPageAdapterBannerVisible, joinScripts,
  effectiveReferrerPolicy, identifierVerdict, inPagePageMeta, inPageStorageVerdicts,
} from '../../supabase/functions/_shared/tracking-check/browser-probe.js';
import { createHash } from 'node:crypto';
import { runBrowserProbe } from '../../supabase/functions/_shared/tracking-check/browserless.ts';

test('picks reject and accept buttons in Swedish and English', () => {
  const c = (...texts) => texts.map((text, index) => ({ index, text }));
  assert.equal(pickConsentButton(c('Inställningar', 'Neka alla', 'Acceptera alla'), 'reject'), 1);
  assert.equal(pickConsentButton(c('Inställningar', 'Neka alla', 'Acceptera alla'), 'accept'), 2);
  assert.equal(pickConsentButton(c('Customize', 'Only necessary cookies', 'Accept all cookies'), 'reject'), 1);
  assert.equal(pickConsentButton(c('Read more', 'Settings'), 'reject'), null);
});

test('collects consent commands, Enhanced Conversions config and storage keys from the page', () => {
  const store = (keys) => ({ length: keys.length, key: (i) => keys[i] });
  globalThis.window = {
    dataLayer: [{ event: 'gtm.js' }, ['consent', 'default', { ad_storage: 'denied', wait_for_update: 500 }], ['config', 'AW-1', { allow_enhanced_conversions: true }]],
    __tcCsp: [{ blockedUrl: 'https://js.hs-scripts.com/1.js', directive: 'script-src-elem' }],
    localStorage: store(['_hjSession']), sessionStorage: store([]),
    document: { documentElement: { outerHTML: '<html></html>' } },
  };
  try {
    const out = inPageCollect(true);
    assert.deepEqual(out.consentCommands, [{ kind: 'default', params: { ad_storage: 'denied', wait_for_update: '500' } }]);
    assert.equal(out.ec, true);
    assert.deepEqual(out.storageKeys, ['_hjSession']);
    assert.equal(out.csp.length, 1);
    assert.equal(out.html, '<html></html>');
  } finally {
    delete globalThis.window;
  }
});

test('the probe source is a valid ES module with a default export', async () => {
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  assert.equal(typeof mod.default, 'function');
});

test('runBrowserProbe posts code and context, unwraps the response and reports errors', async () => {
  let sent;
  const observation = { url: 'https://new.example/', cmp: 'cookieyes', states: [], html: '' };
  const ok = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return Response.json({ data: observation, type: 'application/json' }); };
  const result = await runBrowserProbe({ endpoint: 'https://bl.example/', token: 't k', url: 'https://new.example/', states: ['none'], basicAuth: null, fetchImpl: ok });
  assert.equal(result.cmp, 'cookieyes');
  assert.equal(sent.url, 'https://bl.example/function?token=t%20k&timeout=90000');
  assert.deepEqual(sent.body.context, { url: 'https://new.example/', states: ['none'], basicAuth: null, uaToken: 'CortIQ-TrackingCheck' });
  assert.match(sent.body.code, /export default async function/);

  const denied = async () => new Response('bad token', { status: 401 });
  await assert.rejects(runBrowserProbe({ endpoint: 'https://bl.example', token: 't', url: 'https://new.example/', states: ['none'], basicAuth: null, fetchImpl: denied }), /Browser service 401/);
  await assert.rejects(runBrowserProbe({ endpoint: 'https://bl.example', token: 't', url: 'http://10.0.0.1/', states: ['none'], basicAuth: null, fetchImpl: ok }), /Blocked host/);
});

test('collects Consent Mode defaults from google_tag_data when the dataLayer has none', () => {
  globalThis.window = {
    dataLayer: [['consent', 'update', { analytics_storage: 'granted' }]],
    google_tag_data: { ics: { entries: {
      ad_storage: { default: false }, analytics_storage: { default: 'denied' }, ad_user_data: { default: false }, ad_personalization: { default: true }, functionality_storage: {},
    } } },
    localStorage: { length: 0 }, sessionStorage: { length: 0 },
  };
  try {
    const out = inPageCollect(false);
    assert.deepEqual(out.consentCommands, [
      { kind: 'default', params: { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'granted' } },
      { kind: 'update', params: { analytics_storage: 'granted' } },
    ]);
  } finally {
    delete globalThis.window;
  }
});

test('cmpSignal sees CMPs the visible-banner heuristic cannot (TCF API, globals, shadow DOM, iframes)', () => {
  assert.equal(cmpSignal({}, [], []), false);
  assert.equal(cmpSignal({ __tcfapi() {} }, [], []), true);
  assert.equal(cmpSignal({ UC_UI: {} }, [], []), true);
  assert.equal(cmpSignal({}, ['usercentrics-root '], []), true);
  assert.equal(cmpSignal({}, ['app-shell main'], []), false);
  assert.equal(cmpSignal({}, [], ['https://cdn.privacy-mgmt.com/index.html?message_id=1']), true);
  assert.equal(cmpSignal({}, [], ['https://consent.trustarc.com/x']), true);
  assert.equal(cmpSignal({}, [], ['https://www.youtube.com/embed/x', 'about:blank', '']), false);
});

test('consentSignal recognises stored consent choices', () => {
  assert.equal(consentSignal('', [], false), false);
  assert.equal(consentSignal('', [], true), true, 'Cookiebot.hasResponse');
  assert.equal(consentSignal('a=1; OptanonAlertBoxClosed=2026-10-13T10:00:00Z', [], false), true);
  assert.equal(consentSignal('cookieyes-consent=consentid:abc,consent:no,action:yes,necessary:yes', [], false), true);
  assert.equal(consentSignal('cookieyes-consent=consentid:abc,consent:no,action:no,necessary:yes', [], false), false, 'no decision yet');
  assert.equal(consentSignal('cookieyes-consent=consentid%3Aabc%2Caction%3Ayes', [], false), true, 'URL-encoded cookie');
  assert.equal(consentSignal('cmplz_banner-status=dismissed', [], false), true);
  assert.equal(consentSignal('cmplz_welcome_message_shown=1', [], false), false, 'any cmplz_ cookie is not a choice; only banner-status=dismissed is');
  assert.equal(consentSignal('', ['site_cookie_consent'], false), true, 'CortIQ banner');
  assert.equal(consentSignal('_ga=GA1.1.1', ['other'], false), false);
});

// ── observeState through the real probe module with a fake Puppeteer ─────────────────────
// Each load (goto, then reload) is described by: status, requests, cookies, globals (window
// properties), banner (a visible cookie banner element) and storage (localStorage keys).
// Script bodies read through response.buffer(), across all pages of the fake browser.
const buffered = [];
function fakeBrowser(loadsFor) {
  const browser = {
    agents: [],
    async userAgent() { return 'Mozilla/5.0 HeadlessChrome/156.0.0.0'; },
    async createBrowserContext() {
      return {
        async close() {},
        async newPage() {
          const loads = [];
          let win = null;
          let cookies = [];
          let frames = [];
          let currentSpec = {};
          const main = { url: () => 'https://new.example/' };
          const sub = { url: () => 'https://new.example/' };
          const listeners = [];
          const responseListeners = [];
          const elements = (banner) => (banner ? [{ getBoundingClientRect: () => ({ width: 400, height: 120 }) }] : []);
          // spec.elements: { '<exact selector or #id>': true | { visible: false, checked: true } } — arbitrary
          // extra elements (adapter buttons, checkboxes, adapter-specific banner markup) beyond the generic
          // "cookie" banner above. '#id' keys are also reachable via getElementById.
          const makeElement = (v) => {
            const visible = !(v && v.visible === false);
            return {
              disabled: false, checked: !!(v && v.checked), events: [],
              getBoundingClientRect: () => (visible ? { width: 100, height: 30 } : { width: 0, height: 0 }),
              click() {}, dispatchEvent(e) { this.events.push(e.type); },
            };
          };
          const extraElements = (spec, sel) => {
            const parts = sel.split(',').map((s) => s.trim());
            return Object.entries(spec.elements ?? {}).filter(([key]) => parts.includes(key)).map(([, v]) => makeElement(v));
          };
          let interacted = false;
          // r.frame 'sub': the request comes from an embedded frame. r.body: response body (string) for script hashing;
          // r.respStatus / r.headers: the response's status and headers.
          const emit = (list) => {
            for (const r of list ?? []) {
              const request = { url: () => r.url, postData: () => r.postData ?? null, resourceType: () => 'script', frame: () => (r.frame === 'sub' ? sub : main), ...(r.initiator ? { initiator: () => r.initiator } : {}) };
              for (const fn of listeners) fn(request);
              const res = { request: () => request, url: () => r.url, status: () => r.respStatus ?? 200, headers: () => r.headers ?? {}, buffer: async () => { buffered.push(r.url); return Buffer.from(r.body ?? ''); } };
              for (const fn of responseListeners) fn(res);
            }
          };
          const load = (spec) => {
            currentSpec = spec;
            interacted = false;
            const keys = spec.storage ?? [];
            win = { ...(spec.globals ?? {}), dataLayer: [], localStorage: { length: keys.length, key: (i) => keys[i], getItem: (k) => (spec.storageValues ?? {})[k] ?? null }, sessionStorage: { length: 0 } };
            win.document = {
              title: spec.title ?? '', body: { innerText: '' }, cookie: '', documentElement: { outerHTML: '<html></html>', getAttribute: (n) => (n === 'lang' ? spec.lang ?? null : null) },
              querySelectorAll: (sel) => (/cookie/.test(sel) ? elements(spec.banner) : extraElements(spec, sel)),
              querySelector: (s) => (s === 'h1' && spec.h1 ? { textContent: spec.h1 } : null),
              getElementById: (id) => { const v = (spec.elements ?? {})[`#${id}`]; return v ? makeElement(v) : null; },
              getElementsByTagName: (t) => (t === 'meta' ? (spec.metaReferrer ?? []).map((c) => ({ getAttribute: (n) => ({ name: 'referrer', content: c })[n] ?? null })) : []),
            };
            // A cookie in a later load replaces the one with the same name and domain (the page wrote it again).
            const same = (a, b) => a.name === b.name && (a.domain ?? '') === (b.domain ?? '');
            // spec.frames: [{ url, storage }] — embedded frames and the storage keys inside them.
            frames = (spec.frames ?? []).map((fr) => ({ url: () => fr.url, evaluate: async () => fr.storage ?? [] }));
            cookies = [...cookies.filter((c) => !(spec.cookies ?? []).some((n) => same(c, n))), ...(spec.cookies ?? [])];
            // spec.tags: [{ src, integrity, crossorigin }] — <script> elements in the DOM after the load.
            win.document.scripts = (spec.tags ?? []).map((t) => ({ src: t.src, getAttribute: (n) => t[n] ?? null }));
            emit(spec.requests);
            return { status: () => spec.status ?? 200, headers: () => spec.headers ?? {} };
          };
          const run = (fn, args) => {
            const saved = { window: globalThis.window, document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
            Object.assign(globalThis, { window: win, document: win.document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
            try { return typeof fn === 'string' ? new Function(fn)() : fn(...args); } finally { Object.assign(globalThis, saved); }
          };
          return {
            on(event, fn) { if (event === 'request') listeners.push(fn); if (event === 'response') responseListeners.push(fn); },
            async authenticate() {}, async setViewport() {}, async evaluateOnNewDocument() {},
            async setUserAgent(ua) { browser.agents.push(ua); },
            async goto() { loads.push(...loadsFor()); return load(loads.shift()); },
            async reload() { return load(loads.shift() ?? {}); },
            async waitForNetworkIdle() {},
            // spec.delayed: requests a script sends only after the first user interaction (WP Rocket "delay JS").
            mouse: { async move() { if (!interacted) { interacted = true; emit(currentSpec.delayed); } } },
            url: () => 'https://new.example/', mainFrame: () => main, frames: () => [main, ...frames],
            // spec.rejectEvaluate: ['pageMeta', 'storageVerdicts'] — simulates an execution context destroyed
            // mid-evaluate for those specific window.__tc calls, leaving every other evaluate unaffected.
            async evaluate(fn, ...args) {
              if (typeof fn !== 'string' && (currentSpec.rejectEvaluate ?? []).some((name) => fn.toString().includes(`${name}(`))) {
                throw new Error('execution context was destroyed');
              }
              return run(fn, args);
            },
            async createCDPSession() { return { send: async () => ({ cookies: cookies.map((c) => ({ value: '1', domain: '.new.example', ...c })) }) }; },
          };
        },
      };
    },
  };
  return browser;
}
async function probe(states, loadsByState) {
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  let i = 0;
  const browser = fakeBrowser(() => loadsByState[states[i++]]);
  const res = await mod.default({ page: { browser: () => browser }, context: { url: 'https://new.example/', states, basicAuth: null, uaToken: 'CortIQ-TrackingCheck' } });
  // Every page the probe opens identifies the run, so CortIQ's ingest functions skip it.
  assert.deepEqual(browser.agents, states.map(() => 'Mozilla/5.0 HeadlessChrome/156.0.0.0 CortIQ-TrackingCheck'));
  return Object.fromEntries(res.data.states.map((s) => [s.state, s]));
}
const cookiebot = (hasResponse) => ({ Cookiebot: { hasResponse, submitCustomConsent() {} } });

test('observeState records the HTTP status of the main document', async () => {
  const out = await probe(['none'], { none: [{ status: 500 }] });
  assert.equal(out.none.status, 500);
});

test('observeState moves the mouse after each load so interaction-delayed scripts (WP Rocket) run', async () => {
  const gtm = { url: 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST' };
  const none = await probe(['none'], { none: [{ delayed: [gtm] }] });
  assert.ok(none.none.requests.some((r) => r.url === gtm.url));
  // After a consent choice only the reloaded page view counts, and it needs its own interaction.
  const accept = await probe(['accept'], { accept: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(true), delayed: [gtm] }] });
  assert.equal(accept.accept.method, 'adapter');
  assert.ok(accept.accept.requests.some((r) => r.url === gtm.url));
});

test('observeState only flags Enhanced Conversions on requests to Google hosts', async () => {
  const other = await probe(['none'], { none: [{ requests: [{ url: 'https://crm.example/api?user_data=1&em=x' }] }] });
  assert.equal(other.none.enhancedConversions, false);
  const google = await probe(['none'], { none: [{ requests: [{ url: 'https://www.google.com/ccm/collect?em=tv.1~em.abc' }] }] });
  assert.equal(google.none.enhancedConversions, true);
  // Server-side tagging: a GA4 hit to the site's own domain is forwarded to Google.
  const sgtm = await probe(['none'], { none: [{ requests: [{ url: 'https://analytics.new.example/g/collect?v=2&tid=G-1&em=tv.1~em.abc' }] }] });
  assert.equal(sgtm.none.enhancedConversions, true);
});

test('observeState keeps an adapter choice only when it is verified after the reload', async () => {
  const unverified = await probe(['reject'], { reject: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(false), banner: true }] });
  assert.equal(unverified.reject.method, 'not_automated');
  const viaSignal = await probe(['reject'], { reject: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(true), banner: true }] });
  assert.equal(viaSignal.reject.method, 'adapter');
  const bannerGone = await probe(['reject'], { reject: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(false), banner: false }] });
  assert.equal(bannerGone.reject.method, 'adapter');
  const newCookie = await probe(['reject'], { reject: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(false), banner: true, cookies: [{ name: 'CookieConsent' }] }] });
  assert.equal(newCookie.reject.method, 'adapter');
});

test('observeState does not report "no banner needed" when a CMP is present but not visible', async () => {
  const hidden = await probe(['reject'], { reject: [{ globals: { __tcfapi() {} } }] });
  assert.equal(hidden.reject.method, 'not_automated');
  const none = await probe(['reject'], { reject: [{}] });
  assert.equal(none.reject.method, 'not_needed');
});

// ── a consent choice only counts if the banner was seen first ────────────────────────────

test('observeState reports not_automated when no banner was observed before the action, even if the adapter click succeeds', async () => {
  const cookieyes = { getCkyConsent: () => {} };   // detected via its global, not via querySelector (which the fake harness always returns null for)
  const out = await probe(['reject'], { reject: [
    { globals: cookieyes, banner: false, elements: { '.cky-btn-reject': true } },   // the reject button exists and is clickable...
    { globals: cookieyes, banner: false },
  ] });
  assert.equal(out.reject.bannerSeen, false, 'no generic banner, no adapter-specific banner, no hidden CMP signal for cookieyes');
  assert.equal(out.reject.method, 'not_automated', '...but no banner was ever observed, so the click does not count');
});

test('observeState keeps the adapter method when its own banner element was visible before the action', async () => {
  const cookieyes = { getCkyConsent: () => {} };
  const out = await probe(['reject'], { reject: [
    { globals: cookieyes, banner: false, elements: { '.cky-consent-container': true, '.cky-btn-reject': true } },
    { globals: cookieyes, banner: false },
  ] });
  assert.equal(out.reject.bannerSeen, true, 'cookieyes banner markup matched the adapter-specific selector');
  assert.equal(out.reject.method, 'adapter');
});

test('observeState keeps the adapter method when the generic banner was visible before and gone after', async () => {
  const out = await probe(['reject'], { reject: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(false), banner: false }] });
  assert.equal(out.reject.bannerSeen, true);
  assert.equal(out.reject.method, 'adapter');
});

test('observeState does not count a cookie as new verification evidence when only its value changes on reload', async () => {
  const out = await probe(['reject'], { reject: [
    { globals: cookiebot(false), banner: true, cookies: [{ name: 'CookieConsent', value: 'v1' }] },
    { globals: cookiebot(false), banner: true, cookies: [{ name: 'CookieConsent', value: 'v2' }] },
  ] });
  assert.deepEqual(out.reject.cookies.map((c) => c.name), ['CookieConsent'], 'written again on reload, so it is reported as set after the choice');
  assert.equal(out.reject.method, 'not_automated', 'banner still visible (not gone), no stored-consent signal, no new cookie');
});

test('observeState checks the same adapter-specific banner selector after the reload, not just the generic one (regression)', async () => {
  // OneTrust: detected via its own window global, which also feeds the hidden-CMP signal — bannerSeen is
  // true regardless, but the bug under test is specifically in the *after* check.
  const onetrust = { OneTrust: { AllowAll() {}, RejectAll() {} } };
  const stillThereOT = await probe(['reject'], { reject: [
    { globals: onetrust, elements: { '#onetrust-banner-sdk': true } },
    { globals: onetrust, elements: { '#onetrust-banner-sdk': true } },   // banner markup never actually disappeared
  ] });
  assert.equal(stillThereOT.reject.bannerSeen, true);
  assert.equal(stillThereOT.reject.method, 'not_automated', 'the generic heuristic alone never saw this banner, before or after; checking only the generic one after would wrongly report it "gone"');

  // CookieYes: not in the hidden-CMP globals list, so bannerSeen here only comes from the adapter-specific selector.
  const cookieyes = { getCkyConsent: () => {} };
  const stillThereCky = await probe(['reject'], { reject: [
    { globals: cookieyes, elements: { '.cky-modal': true, '.cky-btn-reject': true } },
    { globals: cookieyes, elements: { '.cky-modal': true } },   // banner markup never actually disappeared
  ] });
  assert.equal(stillThereCky.reject.bannerSeen, true);
  assert.equal(stillThereCky.reject.method, 'not_automated');
});

test('observeState records whether the CMP banner came back after an adapter choice', async () => {
  const onetrust = { OneTrust: { AllowAll() {}, RejectAll() {} } };
  const back = await probe(['reject'], { reject: [
    { globals: onetrust, elements: { '#onetrust-banner-sdk': true } },
    { globals: onetrust, elements: { '#onetrust-banner-sdk': true } },
  ] });
  assert.equal(back.reject.bannerAfterChoice, true, 'measured before the not_automated downgrade');
  const gone = await probe(['reject'], { reject: [
    { globals: onetrust, elements: { '#onetrust-banner-sdk': true } },
    { globals: onetrust },
  ] });
  assert.equal(gone.reject.bannerAfterChoice, false);
  const generic = await probe(['reject'], { reject: [{ globals: cookiebot(false), banner: true }, { globals: cookiebot(false), banner: true }] });
  assert.equal(generic.reject.bannerAfterChoice, null, 'only the generic heuristic saw a banner: not trusted');
  const none = await probe(['none'], { none: [{}] });
  assert.equal(none.none.bannerAfterChoice, null);
});

test('observeState resolves analytics_only/marketing_only to not_needed when no banner and no CMP were seen', async () => {
  const a = await probe(['analytics_only'], { analytics_only: [{}] });
  assert.equal(a.analytics_only.bannerSeen, false);
  assert.equal(a.analytics_only.method, 'not_needed');
  const m = await probe(['marketing_only'], { marketing_only: [{}] });
  assert.equal(m.marketing_only.bannerSeen, false);
  assert.equal(m.marketing_only.method, 'not_needed');
});

test('observeState verifies the Dynamicweb reject adapter via its own banner markup and the choice cookie', async () => {
  const dw = { setOptInCookie: () => {} };
  const out = await probe(['reject'], { reject: [
    { globals: dw, elements: { '#dwCookieModal': true, '#dwCookieDeclineAll': true } },
    { globals: dw, cookies: [{ name: 'Dynamicweb.CookieOptInLevel', value: '0' }] },   // banner gone, choice cookie set
  ] });
  assert.equal(out.reject.bannerSeen, true);
  assert.equal(out.reject.method, 'adapter');
  assert.deepEqual(out.reject.cookies, [{ name: 'Dynamicweb.CookieOptInLevel', domain: '.new.example' }]);
});

test('observeState verifies the Dynamicweb analytics_only (granular) adapter path end-to-end', async () => {
  const dw = { setOptInCookie: () => {} };
  const out = await probe(['analytics_only'], { analytics_only: [
    { globals: dw, elements: {
      '#dwCookieModal': true,
      '#CookieCategory_Statistical': { checked: false }, '#CookieCategory_Marketing': { checked: false },
      '#dwCookieAcceptSelected': true,
    } },
    { globals: dw },   // banner gone after
  ] });
  assert.equal(out.analytics_only.bannerSeen, true);
  assert.equal(out.analytics_only.method, 'adapter');
});

// ── Dynamicweb adapter (verified against a live Dynamicweb site 2026-10-13) ───────────────────────

function fakeDwElement({ visible = true, checked = false } = {}) {
  const el = {
    checked, disabled: false, clicked: false, events: [],
    getBoundingClientRect: () => (visible ? { width: 120, height: 32 } : { width: 0, height: 0 }),
    click() { el.clicked = true; },
    dispatchEvent(e) { el.events.push(e.type); },
  };
  return el;
}

test('detects the Dynamicweb CMP via its global or its modal element', () => {
  globalThis.window = { setOptInCookie: () => {} };
  globalThis.document = { querySelector: () => null, getElementById: () => null };
  try {
    assert.equal(inPageDetectCmp(), 'dynamicweb');
  } finally { delete globalThis.window; delete globalThis.document; }

  globalThis.window = {};
  globalThis.document = { querySelector: () => null, getElementById: (id) => (id === 'dwCookieModal' ? {} : null) };
  try {
    assert.equal(inPageDetectCmp(), 'dynamicweb');
  } finally { delete globalThis.window; delete globalThis.document; }
});

test('inPageAdapterBannerVisible recognises the Dynamicweb modal and nothing for an unknown CMP', () => {
  globalThis.document = { querySelectorAll: (sel) => (sel === '#dwCookieModal' ? [{ getBoundingClientRect: () => ({ width: 500, height: 300 }) }] : []) };
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  try {
    assert.equal(inPageAdapterBannerVisible('dynamicweb'), true);
    assert.equal(inPageAdapterBannerVisible('cookiebot'), false);
    assert.equal(inPageAdapterBannerVisible('unknown'), false);
  } finally { delete globalThis.document; delete globalThis.getComputedStyle; }
});

test('Dynamicweb adapter: reject and accept click dwCookieDeclineAll / dwCookieAcceptAll', () => {
  const declineBtn = fakeDwElement();
  const acceptBtn = fakeDwElement();
  globalThis.window = {};
  globalThis.document = { querySelectorAll: (sel) => ({ '#dwCookieDeclineAll': [declineBtn], '#dwCookieAcceptAll': [acceptBtn] }[sel] ?? []) };
  try {
    assert.equal(inPageApplyAdapter('dynamicweb', 'reject'), true);
    assert.equal(declineBtn.clicked, true);
    assert.equal(inPageApplyAdapter('dynamicweb', 'accept'), true);
    assert.equal(acceptBtn.clicked, true);
  } finally { delete globalThis.document; delete globalThis.window; }
});

test('Dynamicweb adapter: analytics_only checks only Statistical, dispatches change, and clicks the save button once revealed', () => {
  const statistical = fakeDwElement({ checked: false });
  const marketing = fakeDwElement({ checked: false });
  const functional = fakeDwElement({ checked: true });
  const acceptSelected = fakeDwElement({ visible: true });
  globalThis.window = {};
  globalThis.document = {
    getElementById: (id) => ({ CookieCategory_Statistical: statistical, CookieCategory_Marketing: marketing, CookieCategory_Functional: functional }[id] ?? null),
    querySelectorAll: (sel) => (sel === '#dwCookieAcceptSelected' ? [acceptSelected] : []),
  };
  try {
    assert.equal(inPageApplyAdapter('dynamicweb', 'analytics_only'), true);
    assert.equal(statistical.checked, true);
    assert.deepEqual(statistical.events, ['change']);
    assert.equal(marketing.checked, false);
    assert.deepEqual(marketing.events, [], 'already unchecked: no change event needed');
    assert.equal(functional.checked, false);
    assert.deepEqual(functional.events, ['change']);
    assert.equal(acceptSelected.clicked, true);
  } finally { delete globalThis.document; delete globalThis.window; }
});

test('Dynamicweb adapter: falls back to window.acceptCustomSetup() when the save button is still hidden (d-none)', () => {
  const statistical = fakeDwElement({ checked: false });
  const marketing = fakeDwElement({ checked: false });
  const hiddenSaveBtn = fakeDwElement({ visible: false });
  let called = false;
  globalThis.document = {
    getElementById: (id) => ({ CookieCategory_Statistical: statistical, CookieCategory_Marketing: marketing }[id] ?? null),
    querySelectorAll: (sel) => (sel === '#dwCookieAcceptSelected' ? [hiddenSaveBtn] : []),
  };
  globalThis.window = { acceptCustomSetup: () => { called = true; } };
  try {
    assert.equal(inPageApplyAdapter('dynamicweb', 'marketing_only'), true);
    assert.equal(marketing.checked, true);
    assert.equal(called, true);
    assert.equal(hiddenSaveBtn.clicked, false);
  } finally { delete globalThis.document; delete globalThis.window; }
});

test('Dynamicweb adapter: returns false when the save button stays hidden and there is no fallback', () => {
  const statistical = fakeDwElement({ checked: false });
  const marketing = fakeDwElement({ checked: false });
  const hiddenSaveBtn = fakeDwElement({ visible: false });
  globalThis.document = {
    getElementById: (id) => ({ CookieCategory_Statistical: statistical, CookieCategory_Marketing: marketing }[id] ?? null),
    querySelectorAll: (sel) => (sel === '#dwCookieAcceptSelected' ? [hiddenSaveBtn] : []),
  };
  globalThis.window = {};
  try {
    assert.equal(inPageApplyAdapter('dynamicweb', 'analytics_only'), false);
  } finally { delete globalThis.document; delete globalThis.window; }
});


test('requestOrigin tells a page-source script from one injected by another script', () => {
  const doc = 'https://new.example/';
  const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-ABC123';
  assert.equal(requestOrigin({ type: 'parser', url: doc }, doc), 'page');
  assert.equal(requestOrigin({ type: 'script', stack: { callFrames: [{ url: doc }] } }, doc), 'page');
  assert.equal(requestOrigin({ type: 'script', stack: { callFrames: [{ url: '' }], parent: { callFrames: [{ url: doc }, { url: gtm }] } } }, doc), gtm);
  assert.equal(requestOrigin({ type: 'other' }, doc), undefined);
  assert.equal(requestOrigin(undefined, doc), undefined);
});

test('observeState records what loaded each script', async () => {
  const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-ABC123';
  const out = await probe(['none'], { none: [{ requests: [
    { url: gtm, initiator: { type: 'parser' } },
    { url: 'https://js-eu1.hs-scripts.com/1.js', initiator: { type: 'script', stack: { callFrames: [{ url: gtm }] } } },
    { url: 'https://cdn.example/a.js' },
  ] }] });
  assert.deepEqual(out.none.requests.map((r) => r.initiator), ['page', gtm, undefined]);
});

test('observeState tells cookies kept from before "Reject all" from cookies written again or new after it', async () => {
  const out = await probe(['reject'], { reject: [
    { globals: cookiebot(false), banner: true, cookies: [{ name: 'hubspotutk', value: 'a', expires: 100 }, { name: '_zitok', value: 'z', expires: 100 }] },
    { globals: cookiebot(false), banner: false, cookies: [{ name: '_zitok', value: 'z', expires: 200 }, { name: 'om_user_token', value: 't' }] },
  ] });
  assert.deepEqual(out.reject.cookies.map((c) => c.name).sort(), ['_zitok', 'om_user_token'], 'renewed expiry and new cookie');
  assert.deepEqual(out.reject.keptCookies.map((c) => c.name), ['hubspotutk']);
  assert.ok(!('value' in out.reject.cookies[0]), 'values never leave the probe');
  assert.equal(out.reject.method, 'adapter');
});

test('observeState reports no kept cookies for the state without a choice', async () => {
  const out = await probe(['none'], { none: [{ cookies: [{ name: '_ga' }] }] });
  assert.deepEqual(out.none.cookies.map((c) => c.name), ['_ga']);
  assert.deepEqual(out.none.keptCookies, []);
});

test('observeState reads storage inside cross-origin frames, new since the choice', async () => {
  const yt = (storage) => ({ url: 'https://www.youtube-nocookie.com/embed/abc', storage });
  const out = await probe(['reject'], { reject: [
    { globals: cookiebot(false), banner: true, frames: [yt(['yt-player-bandwidth']), { url: 'https://new.example/same-origin', storage: ['own'] }] },
    { globals: cookiebot(false), banner: false, frames: [yt(['yt-player-bandwidth', 'yt-remote-device-id']), { url: 'about:blank', storage: ['x'] }] },
  ] });
  assert.deepEqual(out.reject.frameStorage, [{ origin: 'https://www.youtube-nocookie.com', key: 'yt-remote-device-id' }]);
  const none = await probe(['none'], { none: [{ frames: [yt(['ytidb::LAST_RESULT_ENTRY_KEY'])] }] });
  assert.deepEqual(none.none.frameStorage.map((f) => f.key), ['ytidb::LAST_RESULT_ENTRY_KEY']);
});

// ── Script inventory (plan phase B) ───────────────────────────────────────────────────────
const JQ = 'https://code.jquery.com/jquery-3.7.1.min.js';
const sri256 = (body) => `sha256-${createHash('sha256').update(body).digest('base64')}`;

test('inPageCollect lists external <script> tags with integrity and crossorigin', () => {
  const el = (src, attrs = {}) => ({ src, getAttribute: (n) => attrs[n] ?? null });
  globalThis.window = {
    dataLayer: [], localStorage: { length: 0 }, sessionStorage: { length: 0 },
    document: { documentElement: { outerHTML: '' }, scripts: [el(JQ, { integrity: 'sha384-x', crossorigin: 'anonymous' }), el(''), el('data:text/javascript,1'), el('https://cdn.example/a.js')] },
  };
  try {
    assert.deepEqual(inPageCollect(false).scripts, [
      { src: JQ, integrity: 'sha384-x', crossorigin: 'anonymous' },
      { src: 'https://cdn.example/a.js', integrity: null, crossorigin: null },
    ]);
  } finally {
    delete globalThis.window;
  }
});

test('joinScripts joins requests, tags and hashes, and keeps tags whose request was never seen', () => {
  const hashes = new Map([[JQ, { sha256: 'sha256-a', bytes: 10 }], ['https://big.example/x.js', { bytes: 3e6 }]]);
  const out = joinScripts([JQ, 'https://big.example/x.js', JQ], [{ src: JQ, integrity: 'sha384-x', crossorigin: '' }, { src: 'https://blocked.example/b.js', integrity: null, crossorigin: null }], hashes);
  assert.deepEqual(out, [
    { url: JQ, integrity: 'sha384-x', crossorigin: '', bytes: 10, sha256: 'sha256-a' },
    { url: 'https://big.example/x.js', integrity: null, crossorigin: null, bytes: 3e6 },
    { url: 'https://blocked.example/b.js', integrity: null, crossorigin: null },
  ]);
  assert.equal(joinScripts(Array.from({ length: 400 }, (_, i) => `https://cdn.example/${i}.js`), [], new Map()).length, 300);
});

test('observeState lists main-frame scripts with their tags, and hashes bodies only with all cookies accepted', async () => {
  const load = { tags: [{ src: JQ, integrity: 'sha384-x', crossorigin: 'anonymous' }], requests: [
    { url: JQ, initiator: { type: 'parser' }, body: 'jquery()' },
    { url: 'https://embed.example/player.js', frame: 'sub', body: 'player()' },
  ] };
  buffered.length = 0;
  const out = await probe(['none', 'accept'], { none: [load], accept: [load] });
  assert.deepEqual(out.none.scripts, [{ url: JQ, integrity: 'sha384-x', crossorigin: 'anonymous' }]);
  assert.deepEqual(out.accept.scripts, [{ url: JQ, integrity: 'sha384-x', crossorigin: 'anonymous', bytes: 8, sha256: sri256('jquery()') }]);
  // The embedded frame's script is neither listed nor downloaded.
  assert.deepEqual(buffered, [JQ]);
});

test('observeState skips bodies over 2 MB, non-2xx responses, and stops hashing after 150 scripts', async () => {
  const many = Array.from({ length: 160 }, (_, i) => ({ url: `https://cdn.example/${i}.js`, body: `s${i}` }));
  buffered.length = 0;
  const out = await probe(['accept'], { accept: [{ requests: [
    { url: 'https://cdn.example/huge.js', headers: { 'content-length': String(3 * 1024 * 1024) }, body: 'x' },
    { url: 'https://cdn.example/missing.js', respStatus: 404, body: 'nope' },
    ...many,
  ] }] });
  const by = Object.fromEntries(out.accept.scripts.map((s) => [s.url, s]));
  assert.deepEqual(by['https://cdn.example/huge.js'], { url: 'https://cdn.example/huge.js', integrity: null, crossorigin: null, bytes: 3 * 1024 * 1024 });
  assert.equal(by['https://cdn.example/missing.js'].sha256, undefined);
  assert.equal(out.accept.scripts.length, 162);
  // huge.js takes one of the 150 slots without being downloaded; the 404 takes none.
  assert.equal(out.accept.scripts.filter((s) => s.sha256).length, 149);
  assert.ok(!buffered.includes('https://cdn.example/huge.js'));
  assert.ok(!buffered.includes('https://cdn.example/missing.js'));
});

// ── context privacy risk phase 2: page meta and identifier verdicts ───────────────────────

test('effectiveReferrerPolicy: last valid header token wins, meta overrides, legacy meta keywords mapped', () => {
  assert.equal(effectiveReferrerPolicy(null, []), null);
  assert.equal(effectiveReferrerPolicy('unsafe-url, bogus', []), 'unsafe-url');
  assert.equal(effectiveReferrerPolicy('no-referrer, Strict-Origin', null), 'strict-origin');
  assert.equal(effectiveReferrerPolicy('bogus', ['']), null);
  assert.equal(effectiveReferrerPolicy('strict-origin-when-cross-origin', ['unsafe-url']), 'unsafe-url');
  assert.equal(effectiveReferrerPolicy('unsafe-url', ['no-referrer', 'nonsense']), 'no-referrer');
  assert.equal(effectiveReferrerPolicy(null, ['always']), 'unsafe-url');
  assert.equal(effectiveReferrerPolicy(null, ['never']), 'no-referrer');
  assert.equal(effectiveReferrerPolicy(null, ['default']), 'strict-origin-when-cross-origin');
  assert.equal(effectiveReferrerPolicy(null, ['origin-when-crossorigin']), 'origin-when-cross-origin');
  // Puppeteer/CDP joins repeated response headers with '\n', not ','; meta parsing is unaffected (still ',').
  assert.equal(effectiveReferrerPolicy('no-referrer\nunsafe-url', []), 'unsafe-url');
});

test('identifierVerdict: long-lived from lifetime, high entropy from the value; never returns the value', () => {
  const DAY = 24 * 3600;
  assert.deepEqual(identifierVerdict('3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', 400 * DAY), { longLived: true, highEntropy: true });
  assert.deepEqual(identifierVerdict('123e4567-e89b-12d3-a456-426614174000', Infinity), { longLived: true, highEntropy: true });
  assert.deepEqual(identifierVerdict('3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', null), { longLived: false, highEntropy: true });
  assert.deepEqual(identifierVerdict('3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', 29 * DAY), { longLived: false, highEntropy: true });
  assert.equal(identifierVerdict('consent-given-v2-accepted-all', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('1702400000000', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('aaaaaaaaaaaaaaaa1111', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('{"necessary":true,"analytics":false,"v":2}', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('%7B%22id%22%3A%223f9a1c7e5b2d4f6a8c0e1b3d%22%7D', Infinity).highEntropy, true, 'URL-encoded JSON with an id');
  assert.equal(identifierVerdict('%E0%A4%A', Infinity).highEntropy, false, 'malformed encoding does not throw');
  assert.deepEqual(identifierVerdict(null, Infinity), { longLived: true, highEntropy: false });
});

test('inPagePageMeta reads title, first h1, lang and meta referrer; tolerates a bare DOM', () => {
  const metas = [{ getAttribute: (n) => ({ name: 'Referrer', content: 'unsafe-url' })[n] ?? null }, { getAttribute: (n) => ({ name: 'viewport' })[n] ?? null }];
  globalThis.window = { document: {
    title: '  IVF   treatment ', querySelector: (s) => (s === 'h1' ? { textContent: ' Fertility\n clinic ' } : null),
    documentElement: { getAttribute: (n) => (n === 'lang' ? 'sv-SE' : null) },
    getElementsByTagName: (t) => (t === 'meta' ? metas : []),
  } };
  assert.deepEqual(inPagePageMeta(), { title: 'IVF treatment', h1: 'Fertility clinic', lang: 'sv-SE', metaReferrer: ['unsafe-url'] });
  globalThis.window = { document: { title: '', querySelector: () => { throw new Error('x'); }, documentElement: {} } };
  assert.deepEqual(inPagePageMeta(), { title: null, h1: null, lang: null, metaReferrer: [] });
  delete globalThis.window;
});

test('inPageStorageVerdicts: localStorage only, names and booleans only', () => {
  const values = { xid: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', theme: 'dark' };
  globalThis.window = {
    localStorage: { length: 2, key: (i) => Object.keys(values)[i], getItem: (k) => values[k] },
    sessionStorage: { length: 1, key: () => 'sess', getItem: () => '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e' },
    __tc: { verdict: identifierVerdict },
  };
  assert.deepEqual(inPageStorageVerdicts(), [
    { name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
    { name: 'theme', domain: null, kind: 'local_storage', longLived: true, highEntropy: false },
  ]);
  globalThis.window = { get localStorage() { throw new Error('blocked'); }, __tc: { verdict: identifierVerdict } };
  assert.deepEqual(inPageStorageVerdicts(), []);
  delete globalThis.window;
});

test('probe: page meta from the page and header, identifier verdicts per state, no values in the output', async () => {
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  const far = Date.now() / 1000 + 400 * 24 * 3600;
  const browser = fakeBrowser(() => [{
    headers: { 'referrer-policy': 'no-referrer-when-downgrade' },
    title: 'Book IVF – anna@example.se', h1: 'IVF', lang: 'en',
    cookies: [{ name: 'vid', domain: '.tracker.example', value: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', expires: far }],
    storage: ['xid'], storageValues: { xid: '123e4567-e89b-12d3-a456-426614174000' },
  }]);
  const res = await mod.default({ page: { browser: () => browser }, context: { url: 'https://new.example/', states: ['none'], basicAuth: null, uaToken: 'CortIQ-TrackingCheck' } });
  assert.deepEqual(res.data.pageMeta, { title: 'Book IVF – ~email', h1: 'IVF', lang: 'en', referrerPolicy: 'no-referrer-when-downgrade' });
  assert.deepEqual(res.data.states[0].identifiers, [
    { name: 'vid', domain: '.tracker.example', kind: 'cookie', longLived: true, highEntropy: true },
    { name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
  ]);
  assert.doesNotMatch(JSON.stringify(res.data), /3f9a1c7e5b2d|123e4567|anna@/);
});

test('probe: a bare page gives null page meta fields and session cookies are not long-lived', async () => {
  const out = await probe(['none'], { none: [{ cookies: [{ name: 's', value: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e' }] }] });
  assert.deepEqual(out.none.identifiers, [{ name: 's', domain: '.new.example', kind: 'cookie', longLived: false, highEntropy: true }]);
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  const res = await mod.default({ page: { browser: () => fakeBrowser(() => [{}]) }, context: { url: 'https://new.example/', states: ['none'], basicAuth: null, uaToken: 'x' } });
  assert.deepEqual(res.data.pageMeta, { title: null, h1: null, lang: null, referrerPolicy: null });
});

test('observeState tolerates a destroyed execution context on the pageMeta/storageVerdicts evaluates: state still succeeds, null page meta, no storage identifiers', async () => {
  const out = await probe(['none'], { none: [{
    title: 'Still here', h1: 'Still here',
    cookies: [{ name: 'vid', domain: '.tracker.example', value: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', expires: Date.now() / 1000 + 400 * 24 * 3600 }],
    storage: ['xid'], storageValues: { xid: '123e4567-e89b-12d3-a456-426614174000' },
    rejectEvaluate: ['pageMeta', 'storageVerdicts'],
  }] });
  assert.equal(out.none.error, null);
  assert.equal(out.none.status, 200);
  // The cookie verdict (read outside the rejected evaluate) still comes through; only the storage verdict is lost.
  assert.deepEqual(out.none.identifiers, [{ name: 'vid', domain: '.tracker.example', kind: 'cookie', longLived: true, highEntropy: true }]);
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  const browser = fakeBrowser(() => [{ title: 'Still here', rejectEvaluate: ['pageMeta', 'storageVerdicts'] }]);
  const res = await mod.default({ page: { browser: () => browser }, context: { url: 'https://new.example/', states: ['none'], basicAuth: null, uaToken: 'x' } });
  assert.equal(res.data.pageMeta, null);
});
