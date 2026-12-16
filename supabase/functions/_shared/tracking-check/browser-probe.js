// Browser probe for Tracking Check. buildProbeSource() returns the ES module sent to
// Browserless /function. In-page helpers (inPage*, pickConsentButton) are serialised with
// toString() and run inside the tested page, so they must not reference anything outside
// their own body. observeState/probeMain run in Browserless' Node context with Puppeteer.

import { makeSanitiser } from './url-sanitise.js';

/** in-page: which consent management platform is on the page. */
export function inPageDetectCmp() {
  const w = window;
  if (w.Cookiebot) return 'cookiebot';
  if (w.OneTrust || w.Optanon) return 'onetrust';
  if (w.getCkyConsent || document.querySelector('.cky-consent-container, [data-cky-tag]')) return 'cookieyes';
  if (w.cmplz_set_category || document.querySelector('.cmplz-cookiebanner')) return 'complianz';
  if (w.setOptInCookie || document.getElementById('dwCookieModal')) return 'dynamicweb';
  if (document.getElementById('crtq-consent-banner')) return 'cortiq';
  return null;
}

/** in-page: apply a consent choice through a known CMP. Returns true when the choice was made. */
export function inPageApplyAdapter(cmp, action) {
  const w = window;
  // Only visible, enabled elements count: CMPs often keep hidden copies of their buttons.
  const usable = (selector) => Array.from(document.querySelectorAll(selector)).find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !el.disabled;
  });
  const click = (selector) => {
    const el = usable(selector);
    if (!el) return false;
    el.click();
    return true;
  };
  if (cmp === 'cookiebot' && w.Cookiebot && typeof w.Cookiebot.submitCustomConsent === 'function') {
    const flags = { accept: [true, true, true], reject: [false, false, false], analytics_only: [false, true, false], marketing_only: [false, false, true] }[action];
    w.Cookiebot.submitCustomConsent(flags[0], flags[1], flags[2]);   // preferences, statistics, marketing
    return true;
  }
  if (cmp === 'onetrust' && w.OneTrust) {
    if (action === 'accept' && typeof w.OneTrust.AllowAll === 'function') { w.OneTrust.AllowAll(); return true; }
    if (action === 'reject' && typeof w.OneTrust.RejectAll === 'function') { w.OneTrust.RejectAll(); return true; }
    return false;
  }
  if (cmp === 'cookieyes') {
    if (action === 'accept') return click('.cky-btn-accept');
    if (action === 'reject') return click('.cky-btn-reject');
    return false;
  }
  if (cmp === 'complianz') {
    if (action === 'accept') return click('.cmplz-accept');
    if (action === 'reject') return click('.cmplz-deny');
    return false;
  }
  if (cmp === 'cortiq') {
    if (action === 'accept') return click('#crtq-cb-accept');
    if (action === 'reject') return click('#crtq-cb-necessary');
    const analytics = document.getElementById('crtq-toggle-analytics');
    const marketing = document.getElementById('crtq-toggle-marketing');
    const preferences = document.getElementById('crtq-toggle-preferences');
    if (!analytics || !marketing || !document.getElementById('crtq-cb-save')) return false;
    if (!usable('#crtq-cb-save')) click('#crtq-cb-settings');   // the save button sits in a collapsed settings panel
    analytics.checked = action === 'analytics_only';
    marketing.checked = action === 'marketing_only';
    if (preferences) preferences.checked = false;
    return click('#crtq-cb-save');
  }
  if (cmp === 'dynamicweb') {
    if (action === 'reject') return click('#dwCookieDeclineAll');
    if (action === 'accept') return click('#dwCookieAcceptAll');
    if (action === 'analytics_only' || action === 'marketing_only') {
      const statistical = document.getElementById('CookieCategory_Statistical');
      const marketing = document.getElementById('CookieCategory_Marketing');
      const functional = document.getElementById('CookieCategory_Functional');
      if (!statistical || !marketing) return false;
      const setChecked = (el, checked) => {
        if (!el || el.checked === checked) return;
        el.checked = checked;
        el.dispatchEvent(new Event('change'));   // triggers the page's own toggleAcceptSelected()
      };
      setChecked(statistical, action === 'analytics_only');
      setChecked(marketing, action === 'marketing_only');
      setChecked(functional, false);
      if (usable('#dwCookieAcceptSelected')) return click('#dwCookieAcceptSelected');
      if (typeof w.acceptCustomSetup === 'function') { w.acceptCustomSetup(); return true; }
      return false;
    }
    return false;
  }
  return false;
}

/** in-page: visible clickable elements and their text. */
export function inPageCandidates() {
  const els = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'));
  return els.map((el, index) => {
    const r = el.getBoundingClientRect();
    return { index, visible: r.width > 0 && r.height > 0, text: (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80) };
  }).filter((c) => c.visible && c.text);
}

/** in-page: click the candidate with this index (same element order as inPageCandidates). */
export function inPageClickCandidate(index) {
  const el = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'))[index];
  if (el) el.click();
  return !!el;
}

/** in-page: is anything that looks like a cookie banner visible? */
export function inPageBannerVisible() {
  return Array.from(document.querySelectorAll('[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [id*="gdpr" i], [class*="cmp" i]'))
    .some((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 50 && r.height > 20 && s.display !== 'none' && s.visibility !== 'hidden';
    });
}

/** in-page: is this specific CMP's own banner element visible? Covers markup inPageBannerVisible's generic id/class heuristic can miss. */
export function inPageAdapterBannerVisible(cmp) {
  const selectors = {
    cookiebot: '#CybotCookiebotDialog',
    onetrust: '#onetrust-banner-sdk, #onetrust-pc-sdk, #onetrust-consent-sdk',
    cookieyes: '.cky-consent-container, .cky-modal',
    complianz: '.cmplz-cookiebanner, #cmplz-cookiebanner-container, #cmplz-manage-consent-container',
    cortiq: '#crtq-consent-banner',
    dynamicweb: '#dwCookieModal',
  };
  const sel = selectors[cmp];
  if (!sel) return false;
  return Array.from(document.querySelectorAll(sel)).some((el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 50 && r.height > 20 && s.display !== 'none' && s.visibility !== 'hidden';
  });
}

/**
 * Signs of a consent platform that inPageBannerVisible cannot see: the TCF API, known CMP
 * globals, shadow DOM hosts and CMP iframes. Self-contained (runs in-page via window.__tc).
 * shadowHosts: "id class" of every element with an open shadowRoot. iframeSrcs: iframe src values.
 */
export function cmpSignal(win, shadowHosts, iframeSrcs) {
  const globals = ['__tcfapi', 'UC_UI', 'usercentrics', '__cmp', '_sp_', 'truste', 'Didomi', 'OneTrust', 'Cookiebot'];
  if (globals.some((g) => win[g] !== undefined && win[g] !== null)) return true;
  if (shadowHosts.some((h) => /cookie|consent|usercentrics|cmp/i.test(h))) return true;
  return iframeSrcs.some((src) => {
    let host = '';
    try { host = new URL(src).hostname; } catch (e) { return false; }
    return /consent|sourcepoint|privacy-mgmt|trustarc|usercentrics|didomi/i.test(host);
  });
}

/** in-page: is a consent platform present even though no banner is visible? */
export function inPageCmpPresent() {
  const hosts = Array.from(document.querySelectorAll('*')).filter((el) => el.shadowRoot)
    .map((el) => `${el.id || ''} ${el.getAttribute('class') || ''}`);
  const srcs = Array.from(document.querySelectorAll('iframe')).map((f) => f.getAttribute('src') || '');
  return window.__tc.cmpSignal(window, hosts, srcs);
}

/**
 * Was a consent choice stored? Self-contained (runs in-page via window.__tc).
 * cookieString: document.cookie; storageKeys: localStorage keys; cookiebotResponded: Cookiebot.hasResponse.
 */
export function consentSignal(cookieString, storageKeys, cookiebotResponded) {
  if (cookiebotResponded) return true;
  const cookies = cookieString.split(';').map((c) => {
    const t = c.trim();
    try { return decodeURIComponent(t); } catch (e) { return t; }
  });
  if (cookies.some((c) => /^OptanonAlertBoxClosed=/.test(c))) return true;
  if (cookies.some((c) => /^cookieyes-consent=/.test(c) && /[=,]action:yes(,|$)/.test(c))) return true;
  if (cookies.some((c) => /^cmplz_banner-status=dismissed$/.test(c))) return true;
  return storageKeys.includes('site_cookie_consent');   // CortIQ consent banner
}

/** in-page: does the page show a stored consent choice? */
export function inPageConsentSignal() {
  const keys = [];
  try { for (let i = 0; i < window.localStorage.length; i++) keys.push(window.localStorage.key(i)); } catch (e) { /* storage blocked */ }
  const cb = window.Cookiebot;
  return window.__tc.consentSignal(document.cookie || '', keys, !!(cb && cb.hasResponse));
}

/** Text-based fallback: index of the best matching consent button, or null. Self-contained (runs in-page). */
export function pickConsentButton(candidates, action) {
  const labels = {
    reject: [
      /^(neka|avvisa|avböj|avslå)( alla)?( cookies| kakor)?$/i,
      /^(reject|decline|deny|refuse)( all)?( cookies)?$/i,
      /^(endast|bara|tillåt endast|acceptera endast|godkänn endast) nödvändiga( cookies| kakor)?$/i,
      /^(only|use|allow|accept) (necessary|essential)( cookies)?( only)?$/i,
      /^necessary (cookies )?only$/i,
    ],
    accept: [
      /^(acceptera|godkänn|tillåt)( alla)?( cookies| kakor)?$/i,
      /^jag (godkänner|accepterar)$/i,
      /^(accept|allow|agree to)( all)?( cookies)?$/i,
      /^i (agree|accept)$/i,
    ],
  };
  for (const re of labels[action] || []) {
    const hit = candidates.find((c) => re.test(c.text));
    if (hit) return hit.index;
  }
  return null;
}

/** in-page: storage keys, gtag consent commands, Enhanced Conversions config, CSP violations, external script tags, optional HTML. */
export function inPageCollect(withHtml) {
  const keys = [];
  // window.* everywhere so the function also runs in Node tests with a stubbed window.
  try { for (let i = 0; i < window.localStorage.length; i++) keys.push(window.localStorage.key(i)); } catch (e) { /* storage blocked */ }
  try { for (let i = 0; i < window.sessionStorage.length; i++) keys.push(window.sessionStorage.key(i)); } catch (e) { /* storage blocked */ }
  const consentCommands = [];
  // The Google tag's own consent state also covers defaults set by a CMP template in GTM,
  // which never reach window.dataLayer. Prefer it when present.
  const entries = window.google_tag_data && window.google_tag_data.ics && window.google_tag_data.ics.entries;
  const icsDefault = {};
  if (entries && typeof entries === 'object') {
    for (const k of Object.keys(entries)) {
      const d = entries[k] && entries[k].default;
      if (d === true || d === 'granted') icsDefault[k] = 'granted';
      else if (d === false || d === 'denied') icsDefault[k] = 'denied';
    }
  }
  const fromIcs = Object.keys(icsDefault).length > 0;
  if (fromIcs) consentCommands.push({ kind: 'default', params: icsDefault });
  let ec = false;
  for (const entry of (window.dataLayer || [])) {
    if (!entry || typeof entry !== 'object' || typeof entry.length !== 'number') continue;   // gtag pushes Arguments objects
    const a = Array.prototype.slice.call(entry);
    if (fromIcs && a[0] === 'consent' && a[1] === 'default') continue;
    if (a[0] === 'consent' && (a[1] === 'default' || a[1] === 'update') && a[2] && typeof a[2] === 'object') {
      const params = {};
      for (const k of Object.keys(a[2])) params[k] = String(a[2][k]);
      consentCommands.push({ kind: a[1], params });
    }
    if ((a[0] === 'config' && a[2] && a[2].allow_enhanced_conversions) || (a[0] === 'set' && a[1] === 'user_data')) ec = true;
  }
  // External <script src> tags still in the DOM, with the attributes that make Subresource Integrity work.
  const scripts = [];
  try {
    const tags = (window.document && window.document.scripts) || [];
    for (let i = 0; i < tags.length && scripts.length < 300; i++) {
      const el = tags[i];
      const src = el && el.src;
      if (!src || !/^https?:/.test(src)) continue;
      const attr = (n) => (typeof el.getAttribute === 'function' ? el.getAttribute(n) : null);
      scripts.push({ src, integrity: attr('integrity') || null, crossorigin: attr('crossorigin') });
    }
  } catch (e) { /* DOM not readable */ }
  return {
    storageKeys: keys,
    consentCommands,
    ec,
    scripts,
    csp: (window.__tcCsp || []).slice(0, 500),
    html: withHtml ? window.document.documentElement.outerHTML.slice(0, 1000000) : '',
  };
}

/**
 * What loaded a script, from Puppeteer's request.initiator() (CDP Network.Initiator):
 * 'page' when it is in the page source (a <script src> tag, or an inline script in the HTML), else the URL of the
 * script that injected it (e.g. gtm.js, a CMP or a vendor loader). undefined when unknown.
 * Serialised into the probe: must not reference anything outside its body.
 */
export function requestOrigin(initiator, documentUrl) {
  if (!initiator) return undefined;
  if (initiator.type === 'parser') return 'page';
  let inline = false;
  // The first frame from another URL is the injecting script. Only frames from the document itself means an
  // inline script in the HTML; a GTM Custom HTML tag runs inline too, but gtm.js is further down its stack.
  for (let s = initiator.stack; s; s = s.parent) {
    for (const f of s.callFrames || []) {
      if (!f.url) continue;
      if (f.url !== documentUrl) return f.url;
      inline = true;
    }
  }
  return inline ? 'page' : undefined;
}

/**
 * External scripts of the main document: every script request (in load order) joined with its <script> tag and,
 * when measured, its body hash. Tags whose request was never seen (blocked by CSP) are kept too.
 * Serialised into the probe: must not reference anything outside its body.
 */
export function joinScripts(urls, tags, hashes) {
  const tagOf = new Map();
  for (const t of tags || []) if (t && t.src && !tagOf.has(t.src)) tagOf.set(t.src, t);
  const all = [...new Set([...(urls || []), ...tagOf.keys()])].slice(0, 300);
  return all.map((url) => {
    const tag = tagOf.get(url);
    const entry = { url, integrity: (tag && tag.integrity) || null, crossorigin: tag && tag.crossorigin != null ? String(tag.crossorigin) : null };
    const h = hashes && hashes.get(url);
    if (h && typeof h.bytes === 'number') entry.bytes = h.bytes;
    if (h && h.sha256) entry.sha256 = h.sha256;
    return entry;
  });
}

/**
 * The referrer policy in force for the page's own requests (spec 2026-12-12 §4.2): the last valid token of the
 * Referrer-Policy header, overridden by each <meta name="referrer"> in document order (last valid one wins). Legacy
 * meta keywords are mapped as the HTML standard does. null = none valid (browser default, which sends only the origin
 * cross-site). Serialised into the probe: must not reference anything outside its body.
 */
export function effectiveReferrerPolicy(header, metas) {
  const VALID = ['no-referrer', 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin',
    'same-origin', 'strict-origin', 'strict-origin-when-cross-origin', 'unsafe-url'];
  const LEGACY = { never: 'no-referrer', default: 'strict-origin-when-cross-origin', always: 'unsafe-url', 'origin-when-crossorigin': 'origin-when-cross-origin' };
  const lastValid = (raw, legacy, splitOn) => {
    let found = null;
    for (const part of String(raw || '').split(splitOn)) {
      const t = part.trim().toLowerCase();
      if (VALID.includes(t)) found = t;
      else if (legacy && LEGACY[t]) found = LEGACY[t];
    }
    return found;
  };
  // Puppeteer/CDP joins repeated response headers (incl. Referrer-Policy sent twice) with '\n', not ','.
  let policy = lastValid(header, false, /[,\n]/);
  for (const m of metas || []) { const v = lastValid(m, true, ','); if (v) policy = v; }
  return policy;
}

/**
 * Verdict on one stored value (spec 2026-12-12 §2.1): long-lived = 30 days or more (null = session cookie,
 * Infinity = localStorage); high entropy = a UUID, or an alphanumeric run of 16+ characters with letters and digits
 * and at least 3 bits of Shannon entropy per character. Digit-only values (timestamps, counters) never count.
 * Only the two booleans leave the probe, never the value. Serialised: must not reference anything outside its body.
 */
export function identifierVerdict(value, lifetimeSec) {
  const LONG_LIVED_SEC = 30 * 24 * 3600;
  const longLived = typeof lifetimeSec === 'number' && lifetimeSec >= LONG_LIVED_SEC;
  let s = typeof value === 'string' ? value : '';
  try { s = decodeURIComponent(s); } catch (e) { /* keep raw */ }
  s = s.slice(0, 4096);
  const entropy = (t) => {
    const n = {};
    for (const ch of t) n[ch] = (n[ch] || 0) + 1;
    let h = 0;
    for (const k of Object.keys(n)) { const p = n[k] / t.length; h -= p * Math.log2(p); }
    return h;
  };
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(s);
  const highEntropy = uuid || s.split(/[^A-Za-z0-9]+/).some((t) => t.length >= 16 && /\d/.test(t) && /[A-Za-z]/.test(t) && entropy(t) >= 3);
  return { longLived, highEntropy };
}

/** in-page: the page's title, first h1, lang and <meta name="referrer"> contents, raw (sanitised before it leaves the
 * probe). A DOM that throws gives nulls, never an error. */
export function inPagePageMeta() {
  const d = window.document || {};
  const text = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 1000) : '');
  let h1 = '';
  try { const el = d.querySelector('h1'); h1 = el ? text(el.textContent) : ''; } catch (e) { /* DOM not readable */ }
  let lang = '';
  try { lang = text(d.documentElement.getAttribute('lang')); } catch (e) { /* no lang */ }
  const metaReferrer = [];
  try {
    const metas = d.getElementsByTagName('meta');
    for (let i = 0; i < metas.length && metaReferrer.length < 20; i++) {
      if (String(metas[i].getAttribute('name') || '').toLowerCase() === 'referrer') metaReferrer.push(String(metas[i].getAttribute('content') || ''));
    }
  } catch (e) { /* DOM not readable */ }
  return { title: text(d.title) || null, h1: h1 || null, lang: lang || null, metaReferrer };
}

/** in-page: identifier verdicts for localStorage keys (sessionStorage is not persistent). Uses window.__tc.verdict. */
export function inPageStorageVerdicts() {
  const out = [];
  try {
    const ls = window.localStorage;
    for (let i = 0; i < ls.length && out.length < 150; i++) {
      const name = ls.key(i);
      const v = window.__tc.verdict(ls.getItem(name), Infinity);
      out.push({ name, domain: null, kind: 'local_storage', longLived: v.longLived, highEntropy: v.highEntropy });
    }
  } catch (e) { /* storage blocked */ }
  return out;
}

async function observeState(browser, state, context, inPageSource) {
  const ctx = await (browser.createBrowserContext ? browser.createBrowserContext() : browser.createIncognitoBrowserContext());
  const p = await ctx.newPage();
  const out = { state, method: state === 'none' ? 'not_needed' : 'not_automated', status: 0, requests: [], cookies: [], keptCookies: [], storageKeys: [], frameStorage: [], cspViolations: [], consentCommands: [], enhancedConversions: false, challenge: false, error: null, bannerSeen: false, bannerAfterChoice: null, identifiers: [] };
  let cmp = null;
  let html = '';
  let pageMeta = null;
  const userData = /[?&;]em=|"em"\s*:|user_data/;
  // Enhanced Conversions data only counts on requests to Google (inlined: this function is serialised).
  const googleHost = /(^|\.)(google\.([a-z]{2,3}|com?\.[a-z]{2})|doubleclick\.net|googlesyndication\.com|googleadservices\.com|google-analytics\.com|googletagmanager\.com)$/;
  // A cookie is identified by name|domain. Its value and expiry are only compared inside the probe (never stored),
  // to tell a cookie left over from before the choice from one the page wrote again after it.
  const cookieKey = (c) => `${c.name}|${c.domain}`;
  const cookieSig = (c) => `${c.value}|${c.expires}`;
  // Storage inside embedded frames (video players, chat widgets) belongs to the frame's origin, which the page's own
  // localStorage does not show. Read per cross-origin frame, as "origin|key".
  const frameKeys = async () => {
    if (typeof p.frames !== 'function') return [];
    let top = '';
    try { top = new URL(p.url()).origin; } catch (e) { /* no page URL */ }
    const keys = [];
    for (const f of p.frames().slice(0, 40)) {
      if (f === p.mainFrame()) continue;
      let origin = '';
      try { origin = new URL(f.url()).origin; } catch (e) { continue; }
      if (!/^https?:/.test(origin) || origin === top) continue;
      // A frame that never answers (busy or detached) must not stall the run.
      const found = await Promise.race([f.evaluate(() => {
        const k = [];
        for (const st of [window.localStorage, window.sessionStorage]) {
          try { for (let i = 0; i < st.length && k.length < 200; i++) k.push(st.key(i)); } catch (e) { /* storage blocked */ }
        }
        return k;
      }), new Promise((r) => setTimeout(() => r([]), 3000))]).catch(() => []);
      for (const k of found) keys.push(`${origin}|${k}`);
    }
    return keys;
  };
  const snapshot = async (cdp) => new Map((await cdp.send('Network.getAllCookies')).cookies.map((c) => [cookieKey(c), cookieSig(c)]));
  // GA4 hits through server-side tagging on the site's own domain also go to Google.
  const ga4Hit = (u) => u.pathname === '/g/collect' && /[?&]tid=G-/.test(u.search);
  // Scripts of the main document (not of embedded frames), for the script inventory. Cleared with the requests on reload.
  const mainScripts = [];
  const inMainFrame = (r) => {
    try { return typeof r.frame !== 'function' || !r.frame() || typeof p.mainFrame !== 'function' || r.frame() === p.mainFrame(); } catch (e) { return false; }
  };
  // With all cookies accepted, hash each script body (SRI format) so a later run can tell when a vendor's file changed.
  // Hashes survive the reload: the same URL serves the same body within one run.
  const hashes = new Map();
  const hashJobs = [];
  const MAX_HASHED = 150;
  const MAX_BYTES = 2 * 1024 * 1024;
  const sriHash = async (buf) => {
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', buf));
    if (typeof Buffer !== 'undefined') return `sha256-${Buffer.from(digest).toString('base64')}`;
    let bin = '';
    for (const b of digest) bin += String.fromCharCode(b);
    return `sha256-${btoa(bin)}`;
  };
  if (state === 'accept') {
    p.on('response', (res) => {
      let req = null;
      let url = '';
      try { req = res.request(); url = res.url(); } catch (e) { return; }
      if (!req || req.resourceType() !== 'script' || !inMainFrame(req) || !/^https?:/.test(url)) return;
      if (hashes.has(url) || hashes.size >= MAX_HASHED) return;
      const status = res.status();
      if (status < 200 || status >= 300) return;
      const entry = {};
      hashes.set(url, entry);
      hashJobs.push((async () => {
        const length = Number((res.headers() || {})['content-length']);
        if (length > MAX_BYTES) { entry.bytes = length; return; }
        const buf = await res.buffer();
        entry.bytes = buf.length;
        if (buf.length <= MAX_BYTES) entry.sha256 = await sriHash(buf);
      })().catch(() => {}));
    });
  }
  // Some sites delay scripts until the first user interaction (WP Rocket "Delay JavaScript execution"
  // loads GTM on mousemove/keydown/touch). A real visitor triggers that at once, so move the mouse after
  // every load. Never scroll or click here: some cookie banners treat scrolling as consent.
  const interact = async () => {
    await p.mouse.move(200, 200);
    await p.mouse.move(420, 360, { steps: 5 });
    await p.waitForNetworkIdle({ idleTime: 1500, timeout: 10000 }).catch(() => {});
  };
  p.on('request', (r) => {
    const url = r.url();
    if (out.requests.length >= 2000 || !/^https?:/.test(url)) return;
    let toGoogle = false;
    try { const u = new URL(url); toGoogle = googleHost.test(u.hostname) || ga4Hit(u); } catch (e) { /* not a URL */ }
    if (toGoogle && (userData.test(url) || userData.test(r.postData() || ''))) out.enhancedConversions = true;
    const type = r.resourceType();
    const entry = { url, type };
    if (type === 'script' && typeof r.initiator === 'function') {
      let doc = '';
      try { doc = r.frame() ? r.frame().url() : ''; } catch (e) { /* detached frame */ }
      const initiator = requestOrigin(r.initiator(), doc);
      if (initiator) entry.initiator = initiator;
    }
    out.requests.push(entry);
    if (type === 'script' && mainScripts.length < 300 && !mainScripts.includes(url) && inMainFrame(r)) mainScripts.push(url);
  });
  try {
    if (context.basicAuth) await p.authenticate(context.basicAuth);
    // Marks the run so CortIQ's own ingest functions do not count it as a visit (tracking-check-ua.ts).
    if (context.uaToken) await p.setUserAgent(`${await browser.userAgent()} ${context.uaToken}`);
    await p.setViewport({ width: 1366, height: 900 });
    await p.evaluateOnNewDocument(() => {
      window.__tcCsp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__tcCsp.push({ blockedUrl: e.blockedURI, directive: e.effectiveDirective }));
    });
    const res = await p.goto(context.url, { waitUntil: 'load', timeout: 30000 });
    await p.waitForNetworkIdle({ idleTime: 1500, timeout: 10000 }).catch(() => {});
    await interact();
    await p.evaluate(inPageSource);
    const status = res ? res.status() : 0;
    out.status = status;
    const text = await p.evaluate(() => document.title + ' ' + (document.body ? document.body.innerText.slice(0, 3000) : ''));
    if ([403, 429, 503].includes(status) && /just a moment|attention required|captcha|verify you are human|errors\.edgesuite\.net/i.test(text)) {
      out.challenge = true;
      return { out, cmp, html, pageMeta };
    }
    cmp = await p.evaluate(() => window.__tc.detect());
    // Page text and referrer policy of the first load (spec 2026-12-12 §4.1–4.2); sanitised in sanitiseProbeOutput.
    // Optional fields: a destroyed execution context must not fail the whole state.
    const meta = await p.evaluate(() => window.__tc.pageMeta()).catch(() => null);
    const policyHeader = res && typeof res.headers === 'function' ? (res.headers() || {})['referrer-policy'] : null;
    pageMeta = meta ? { title: meta.title, h1: meta.h1, lang: meta.lang, referrerPolicy: effectiveReferrerPolicy(policyHeader, meta.metaReferrer) } : null;
    // A consent choice only counts as automated if a banner was observed before the action: visibly
    // (generically or via this CMP's own markup), or as a hidden/shadow/iframe CMP signal. Otherwise
    // the method is `not_automated`, never `adapter`/`text`, even when the click or API call "succeeds".
    const bannerVisibleBefore = await p.evaluate(() => window.__tc.bannerVisible());
    const adapterBannerVisibleBefore = cmp ? await p.evaluate((c) => window.__tc.adapterBannerVisible(c), cmp) : false;
    const cmpPresentBefore = await p.evaluate(() => window.__tc.cmpPresent());
    const bannerVisible = bannerVisibleBefore || adapterBannerVisibleBefore;
    out.bannerSeen = bannerVisible || cmpPresentBefore;
    const cdp = await p.createCDPSession();
    let before = new Map();
    let afterClick = null;
    let beforeKeys = new Set();
    let beforeFrameKeys = new Set();
    let done = false;
    if (state !== 'none') {
      before = await snapshot(cdp);
      beforeKeys = new Set((await p.evaluate(() => window.__tc.collect(false))).storageKeys);
      beforeFrameKeys = new Set(await frameKeys());
      done = cmp ? await p.evaluate((c, a) => window.__tc.apply(c, a), cmp, state) : false;
      if (done) out.method = out.bannerSeen ? 'adapter' : 'not_automated';
      else if (state === 'accept' || state === 'reject') {
        const idx = await p.evaluate((a) => window.__tc.pick(window.__tc.candidates(), a), state);
        if (idx !== null && await p.evaluate((i) => window.__tc.click(i), idx)) { done = true; out.method = out.bannerSeen ? 'text' : 'not_automated'; }
      }
      if (!done && !out.bannerSeen && !cmp) out.method = 'not_needed';
      if (done) {
        await p.waitForNetworkIdle({ idleTime: 1000, timeout: 8000 }).catch(() => {});
        afterClick = await snapshot(cdp);
        out.requests.length = 0;   // observe the next page view after the choice
        mainScripts.length = 0;
        out.enhancedConversions = false;
        const reloaded = await p.reload({ waitUntil: 'load', timeout: 30000 });
        out.status = reloaded ? reloaded.status() : 0;
        await p.waitForNetworkIdle({ idleTime: 1500, timeout: 10000 }).catch(() => {});
        await interact();
        await p.evaluate(inPageSource);
      }
    }
    const cookies = (await cdp.send('Network.getAllCookies')).cookies;
    const collected = await p.evaluate((h) => window.__tc.collect(h), state === 'accept' || (state === 'none' && !context.states.includes('accept')));
    // New: not there before the choice. Renewed: there before, but deleted at the choice or written again on the next
    // page view (changed value or expiry). Kept: there before and untouched since the choice took effect.
    const kept = (c) => before.has(cookieKey(c)) && (!afterClick || afterClick.get(cookieKey(c)) === cookieSig(c));
    const fresh = cookies.filter((c) => !before.has(cookieKey(c)));
    out.cookies = cookies.filter((c) => !kept(c)).map((c) => ({ name: c.name, domain: c.domain }));
    out.keptCookies = cookies.filter(kept).map((c) => ({ name: c.name, domain: c.domain }));
    // Identifier verdicts: the value and expiry are read here and never leave the probe (spec 2026-12-12 §2.1).
    const nowSec = Date.now() / 1000;
    const lifetime = (c) => (c.session || !(c.expires > 0) ? null : c.expires - nowSec);
    const cookieVerdicts = cookies.slice(0, 150).map((c) => {
      const v = identifierVerdict(c.value, lifetime(c));
      return { name: c.name, domain: c.domain, kind: 'cookie', longLived: v.longLived, highEntropy: v.highEntropy };
    });
    out.identifiers = [...cookieVerdicts, ...(await p.evaluate(() => window.__tc.storageVerdicts()).catch(() => []))].slice(0, 300);
    out.storageKeys = collected.storageKeys.filter((k) => !beforeKeys.has(k));
    out.frameStorage = [...new Set(await frameKeys())].filter((k) => !beforeFrameKeys.has(k)).map((k) => {
      const i = k.indexOf('|');
      return { origin: k.slice(0, i), key: k.slice(i + 1) };
    });
    out.cspViolations = collected.csp;
    out.consentCommands = collected.consentCommands;
    out.enhancedConversions = out.enhancedConversions || collected.ec;
    html = collected.html;
    // Bodies still downloading get a short grace period; a script without a hash is still listed.
    if (hashJobs.length) await Promise.race([Promise.all(hashJobs), new Promise((r) => setTimeout(r, 5000))]);
    out.scripts = joinScripts(mainScripts, collected.scripts, hashes);
    if (done) {
      // A click or API call is not proof: keep the state only if the choice visibly took effect.
      // bannerGone only counts if the banner was actually visible before the action (not just a hidden CMP
      // signal), and "visible" is checked the same way on both sides (generic heuristic or this CMP's own
      // markup) — a banner only ever found via the adapter-specific selector must be checked for using that
      // same selector after the reload, not just the generic one.
      const adapterBannerVisibleAfter = cmp ? await p.evaluate((c) => window.__tc.adapterBannerVisible(c), cmp) : false;
      const bannerVisibleAfter = (await p.evaluate(() => window.__tc.bannerVisible())) || adapterBannerVisibleAfter;
      // "Choice not remembered" is only trusted when the CMP's own API applied the choice and its own banner
      // markup was seen on both sides: a text-heuristic click that missed would look the same.
      if (out.method === 'adapter' && adapterBannerVisibleBefore) out.bannerAfterChoice = adapterBannerVisibleAfter;
      const bannerGone = bannerVisible && !bannerVisibleAfter;
      const stored = bannerGone || await p.evaluate(() => window.__tc.storedConsent());
      if (!stored && !fresh.length && !out.storageKeys.length) out.method = 'not_automated';
    }
  } catch (e) {
    out.error = (e && e.message) || String(e);
  } finally {
    await ctx.close().catch(() => {});
  }
  return { out, cmp, html, pageMeta };
}

/** Node context: strips query values, emails and identifiers before the observation leaves the browser service.
 * The per-state field list here mirrors sanitiseState in sanitise-observation.ts — kept separate because this
 * one must stay self-contained (serialised with toString() into the probe); the two are checked for parity in
 * tracking-check-sanitise-observation.test.mjs. Keep both in sync when a state field changes.
 * `identifiers` carries booleans unchanged, but `name` (I-2: a cookie/storage key, published verbatim on the
 * public risk section) goes through `sanitiseIdentifierName` on both sides; `pageMeta` goes through
 * `makeSanitiser().sanitisePageMeta` on both sides. */
export function sanitiseProbeOutput(data, s) {
  const st = (x) => ({
    ...x,
    error: x.error == null ? x.error : s.sanitiseText(x.error),
    requests: x.requests.map((r) => ({ ...r, url: s.sanitiseUrl(r.url), ...(r.initiator && r.initiator !== 'page' ? { initiator: s.sanitiseUrl(r.initiator) } : {}) })),
    cspViolations: x.cspViolations.map((v) => ({ ...v, blockedUrl: s.sanitiseUrl(v.blockedUrl) })),
    ...(x.scripts ? { scripts: x.scripts.map((y) => ({ ...y, url: s.sanitiseUrl(y.url) })) } : {}),
    ...(x.identifiers ? { identifiers: x.identifiers.map((k) => ({ ...k, name: s.sanitiseIdentifierName(k.name) ?? '' })) } : {}),
  });
  return { ...data, url: s.sanitiseUrl(data.url), states: data.states.map(st), ...('pageMeta' in data ? { pageMeta: s.sanitisePageMeta(data.pageMeta) } : {}) };
}

async function probeMain({ page, context, inPageSource }) {
  const browser = page.browser();
  const results = await Promise.all(context.states.map((s) => observeState(browser, s, context, inPageSource)));
  return {
    data: sanitiseProbeOutput({
      url: context.url,
      cmp: results.map((r) => r.cmp).find(Boolean) || null,
      pageMeta: results.map((r) => r.pageMeta).find(Boolean) || null,
      states: results.map((r) => r.out),
      html: results.map((r) => r.html).find(Boolean) || '',
    }, makeSanitiser()),
    type: 'application/json',
  };
}

export function buildProbeSource() {
  const inPage = `window.__tc = { detect: ${inPageDetectCmp}, apply: ${inPageApplyAdapter}, candidates: ${inPageCandidates}, click: ${inPageClickCandidate}, bannerVisible: ${inPageBannerVisible}, adapterBannerVisible: ${inPageAdapterBannerVisible}, pick: ${pickConsentButton}, collect: ${inPageCollect}, cmpSignal: ${cmpSignal}, cmpPresent: ${inPageCmpPresent}, consentSignal: ${consentSignal}, storedConsent: ${inPageConsentSignal}, pageMeta: ${inPagePageMeta}, storageVerdicts: ${inPageStorageVerdicts}, verdict: ${identifierVerdict} };`;
  return [
    `const IN_PAGE = ${JSON.stringify(inPage)};`,
    requestOrigin.toString(),
    joinScripts.toString(),
    effectiveReferrerPolicy.toString(),
    identifierVerdict.toString(),
    observeState.toString(),
    makeSanitiser.toString(),
    sanitiseProbeOutput.toString(),
    probeMain.toString(),
    'export default async function ({ page, context }) { return probeMain({ page, context, inPageSource: IN_PAGE }); }',
  ].join('\n');
}
