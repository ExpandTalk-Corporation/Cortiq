/**
 * CortIQ Advanced Tracking Script
 * Unified visitor profiling with AI agent detection
 * Version: 5.5.30 (shared with the WordPress plugin — see src/lib/plugin-version.ts)
 *
 * Usage:
 * <script>
 *   window.cortiqConfig = {
 *     siteId: 'your-site-uuid',
 *     apiUrl: 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1'
 *   };
 * </script>
 * <script src="/spa-tracking.js"></script>
 */

(function() {
  'use strict';

  // Keep in sync with wordpress-plugin/cortiq-analytics.php (CORTIQ_VERSION).
  const CORTIQ_VERSION = '5.5.30';

  // Configuration: window.cortiqConfig, overridden by data-* attributes on this script
  // tag, so a single-tag install (<script src=… data-site-id=…>) works and a tag that
  // names its own site is never redirected by a global config from another install.
  const config = Object.assign({}, window.cortiqConfig || window.wfaConfig || {}, readScriptAttributes());

  function readScriptAttributes() {
    let el = document.currentScript;
    if (!el && typeof document.querySelector === 'function') el = document.querySelector('script[src*="spa-tracking"], script[src*="cortiq.js"]');
    if (!el || typeof el.getAttribute !== 'function') return {};
    const out = {};
    const map = { 'site-id': 'siteId', 'api-key': 'apiKey', 'api-url': 'apiUrl', 'exclude-paths': 'excludePaths', 'auth-path': 'authPath', 'tenant-id': 'tenantId', 'session-timeout': 'sessionTimeout' };
    for (const name in map) { const v = el.getAttribute('data-' + name); if (v) out[map[name]] = v; }
    for (const name of ['cookieless', 'exclude-iframes']) {
      if (el.getAttribute('data-' + name) === 'true') out[name === 'cookieless' ? 'cookieless' : 'excludeIframes'] = true;
    }
    if (el.getAttribute('data-session-storage') === 'false') out.sessionStorage = false;
    return out;
  }
  // --- API routing (spec 2026-11-18 phase 2): send through the CortIQ geo Worker, which adds
  // signed Cloudflare country/region. If it fails (blocked, over quota, outage), resend that
  // request directly and stay direct for this page load. A site with its own apiUrl, or
  // geoUrl: false, never goes through the Worker. Nothing is stored.
  var DIRECT_URL = 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1';
  var GEO_URL = 'https://cortiq-geo.cortiq.workers.dev';
  var API_DIRECT = config.apiUrl || DIRECT_URL;
  var API_URL = config.geoUrl === false ? API_DIRECT
    : (config.geoUrl || (API_DIRECT === DIRECT_URL ? GEO_URL : API_DIRECT));
  // credentials: 'omit' on every call: the direct supabase.co host can set a __cf_bm cookie,
  // which browsers only store for credentialed requests (legal review 2026-11, point 4a).
  function apiFetch(path, init) {
    init = Object.assign({}, init, { credentials: 'omit' });
    var base = API_URL;
    var direct = function () { API_URL = API_DIRECT; return fetch(API_DIRECT + path, init); };
    if (base === API_DIRECT) return fetch(base + path, init);
    return fetch(base + path, init).then(function (res) {
      return res.headers.get('x-cortiq-geo-proxy') === 'error' ? direct() : res;
    }, direct);
  }
  // --- end API routing
  const SITE_ID = config.siteId || config.companyId;
  const API_KEY = config.apiKey;
  const CONTENT_TYPE = config.contentType || 'page';
  const PLATFORM = config.platform || 'web';
  // Cookieless controls identity/storage, not legal permission. This client script
  // requires analytics consent in either mode. Server-only measurement is separate.
  const COOKIELESS = config.cookieless === true;
  // Cookieless keeps the session id in sessionStorage after consent, so a visit survives full
  // page loads within the tab. sessionStorage: false (data-session-storage="false") keeps it in
  // memory only: nothing is written, and every full page load starts a new visit.
  const MEMORY_ONLY_SESSION = COOKIELESS && (config.sessionStorage === false || config.sessionStorage === 'false');
  // Sent with every event: 'page' sessions (id in memory only) end at each full page load, so the
  // funnel reports leave them out and count them separately.
  const SESSION_SCOPE = MEMORY_ONLY_SESSION ? 'page' : 'tab';
  // Optional scoping / parity config (all opt-in via window.cortiqConfig).
  const EXCLUDE_IFRAMES = config.excludeIframes === true;
  const EXCLUDE_PATHS = (config.excludePaths || '').split(',').map(s => s.trim()).filter(Boolean);
  const AUTH_PATH = config.authPath || '/admin';
  const TENANT_ID = config.tenantId || null;

  // GA4-style session timeout: a session ends after this many minutes without tracked
  // activity (page views and events). Inactivity only: no split at midnight or on a campaign
  // change. Per site (sites.session_timeout_minutes, 5-240): the install snippet passes it as
  // cortiqConfig.sessionTimeout and track-event returns it with each page view. Default 30.
  const DEFAULT_SESSION_TIMEOUT_MINUTES = 30;
  const SESSION_EXPIRES_KEY = 'cortiq_session_expires';
  function sessionTimeoutMinutes(value) {
    const n = value === null || value === undefined || value === '' ? NaN : Number(value);
    return Number.isInteger(n) && n >= 5 && n <= 240 ? n : DEFAULT_SESSION_TIMEOUT_MINUTES;
  }
  let SESSION_TIMEOUT_MS = sessionTimeoutMinutes(config.sessionTimeout) * 60000;

  if (!SITE_ID) {
    console.error('CortIQ Tracking: Missing siteId (set window.cortiqConfig.siteId or data-site-id on the script tag)');
    return;
  }

  // Global state
  let VISITOR_ID = null;
  let VISITOR_PROFILE = null;
  let IDENTIFICATION_COMPLETE = false;
  let MEMORY_SESSION_ID = null; // in-memory session id (cookieless with sessionStorage: false)
  let MEMORY_SESSION_EXPIRES = 0; // when MEMORY_SESSION_ID expires (epoch ms)
  let LAST_ACTIVITY = 0; // last tracked activity in this page (epoch ms)
  let SESSION_ID = null;
  let consentOverride = null;
  let consentGeneration = 0;
  let analyticsStarted = false;
  let listenersInstalled = false;
  let securityStarted = false;
  let aiReferralTracked = false;

  // Security/bot-detection session id. In-memory only, never written to the
  // visitor's device and never cross-visit — this identifies a single page
  // context for grouping strictly-necessary security beacons, nothing more.
  const SECURITY_SESSION_ID = (function () {
    try { return 'sess_' + crypto.randomUUID(); }
    catch (_) { return 'sess_' + Math.random().toString(36).slice(2) + Date.now().toString(36); }
  })();

  function newSessionId() {
    try { return 'sess_' + crypto.randomUUID(); }
    catch (_) { return 'sess_' + Math.random().toString(36).slice(2) + Date.now().toString(36); }
  }

  // Per-session identifier. Deliberately NOT a device fingerprint: a random UUID kept only
  // after analytics consent. Each call counts as activity: it returns the current session's
  // id and extends it, or starts a new session when the last activity is older than the
  // timeout. The expiry is stored next to the id, under the same consent and lifetime.
  function getOrCreateSessionId() {
    if (!hasStoredAnalyticsConsent()) return null;
    const now = Date.now();
    LAST_ACTIVITY = now;
    // Memory-only session (cookieless with sessionStorage: false): nothing is written to the
    // visitor's device, so the id never persists beyond the current page context.
    if (MEMORY_ONLY_SESSION) {
      if (!MEMORY_SESSION_ID || now > MEMORY_SESSION_EXPIRES) MEMORY_SESSION_ID = newSessionId();
      MEMORY_SESSION_EXPIRES = now + SESSION_TIMEOUT_MS;
      return MEMORY_SESSION_ID;
    }
    let id = null;
    try {
      id = sessionStorage.getItem('cortiq_session_id');
      // An id without an expiry comes from a tracker before 5.5.12 or from the consent
      // banner: keep it and start the clock now.
      const expires = Number(sessionStorage.getItem(SESSION_EXPIRES_KEY));
      if (id && expires > 0 && now > expires) id = null;
    } catch (_) { /* Storage or browser capability unavailable. */ }
    if (!id) id = newSessionId();
    try {
      sessionStorage.setItem('cortiq_session_id', id);
      sessionStorage.setItem(SESSION_EXPIRES_KEY, String(now + SESSION_TIMEOUT_MS));
    } catch (_) { /* Storage or browser capability unavailable. */ }
    return id;
  }

  // Every tracked activity goes through here, so the session id rotates within a page (an
  // SPA, or a tab left open) as soon as the visitor comes back after the timeout.
  function touchSession() {
    SESSION_ID = getOrCreateSessionId();
    return SESSION_ID;
  }

  // The site's timeout as track-event reports it (sites.session_timeout_minutes). It wins over
  // the snippet value and also re-dates the current session's expiry.
  function applySessionTimeout(minutes) {
    if (minutes === null || minutes === undefined) return;
    const ms = sessionTimeoutMinutes(minutes) * 60000;
    if (ms === SESSION_TIMEOUT_MS) return;
    SESSION_TIMEOUT_MS = ms;
    if (!LAST_ACTIVITY || !SESSION_ID || !hasStoredAnalyticsConsent()) return;
    if (MEMORY_ONLY_SESSION) {
      if (MEMORY_SESSION_ID === SESSION_ID) MEMORY_SESSION_EXPIRES = LAST_ACTIVITY + ms;
      return;
    }
    try {
      if (sessionStorage.getItem('cortiq_session_id') === SESSION_ID) {
        sessionStorage.setItem(SESSION_EXPIRES_KEY, String(LAST_ACTIVITY + ms));
      }
    } catch (_) { /* Storage or browser capability unavailable. */ }
  }

  // Extract UTM parameters from URL
  function getUTMParams() {
    const urlParams = new URLSearchParams(window.location.search);
    return {
      utmSource: urlParams.get('utm_source'),
      utmMedium: urlParams.get('utm_medium'),
      utmCampaign: urlParams.get('utm_campaign')
    };
  }

  // A stored choice counts only until its expiresAt. WordPress plugin < 5.4.0 saved
  // { timestamp, consentId, policyVersion } without expiresAt; honour those for the
  // plugin's default 365-day cooldown so installed sites keep working until they update.
  const LEGACY_CONSENT_MAX_AGE = 365 * 24 * 60 * 60 * 1000;
  function consentUnexpired(saved) {
    // ISO date (CortIQ banner) or epoch milliseconds (some custom banners/CMPs).
    if (saved.expiresAt != null) {
      const exp = typeof saved.expiresAt === 'number' ? saved.expiresAt : Date.parse(saved.expiresAt);
      return Number.isFinite(exp) && exp > Date.now();
    }
    const legacy = typeof saved.timestamp === 'number' && saved.timestamp <= Date.now() &&
      typeof saved.consentId === 'string' && saved.policyVersion != null;
    return legacy && saved.timestamp + LEGACY_CONSENT_MAX_AGE > Date.now();
  }

  // Check if visitor has given marketing/advertising consent
  function hasMarketingConsent() {
    if (COOKIELESS) return false;
    // GPC wins (spec 2026-11-18 AC6): overrides consentOverride, Cookiebot, stored consent and
    // Google consent, even when one of those says marketing was granted.
    try { if (navigator.globalPrivacyControl === true) return false; } catch (_) {}
    if (consentOverride) return consentOverride.marketing === true;
    if (window.Cookiebot) return window.Cookiebot.consent?.marketing === true;
    try {
      const stored = localStorage.getItem('site_cookie_consent');
      const saved = stored ? JSON.parse(stored) : null;
      if (saved?.marketing === true && consentUnexpired(saved)) return true;
    } catch (_) { /* Storage or browser capability unavailable. */ }
    if (!hasCortiqOrCookiebotConsent()) return readGoogleConsent()?.marketing === true;
    return false;
  }

  // Extract ad click IDs — only called when marketing consent is given
  // GDPR: click IDs are pseudonymous identifiers tied to paid ad sessions.
  // They require marketing consent under ePrivacy / GDPR Art. 6.1.a.
  function getClickIds() {
    if (!hasMarketingConsent()) return null;
    const p = new URLSearchParams(window.location.search);
    const ids = {
      gclid: p.get('gclid'),
      fbclid: p.get('fbclid'),
      msclkid: p.get('msclkid'),
      ttclid: p.get('ttclid'),
      li_fat_id: p.get('li_fat_id')
    };
    // Only return object if at least one click ID is present
    const hasAny = Object.values(ids).some(Boolean);
    if (!hasAny) return null;
    // Persist in sessionStorage for use in conversion events later
    try { sessionStorage.setItem('cortiq_click_ids', JSON.stringify(ids)); } catch (_) { /* Storage or browser capability unavailable. */ }
    return ids;
  }

  // Retrieve previously stored click IDs (for conversion events on later pages)
  function getStoredClickIds() {
    if (!hasMarketingConsent()) return null;
    try {
      const stored = sessionStorage.getItem('cortiq_click_ids');
      return stored ? JSON.parse(stored) : null;
    } catch (_) { return null; }
  }

  // Get device type
  function getDeviceType() {
    const width = window.innerWidth;
    if (width < 768) return 'mobile';
    if (width < 1024) return 'tablet';
    return 'desktop';
  }

  function getTimeZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (_) { return null; }
  }

  // Identify visitor (called once on page load)
  async function identifyVisitor() {
    if (COOKIELESS || !hasStoredAnalyticsConsent()) return null;
    if (!SESSION_ID) SESSION_ID = getOrCreateSessionId();
    const generation = consentGeneration;
    try {
      const utm = getUTMParams();

      const clickIds = getClickIds();
      const payload = {
        siteId: SITE_ID,
        sessionId: SESSION_ID,
        userAgent: navigator.userAgent,
        screenResolution: `${screen.width}x${screen.height}`,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        timezone: new Date().getTimezoneOffset(),
        timeZone: getTimeZone(),
        language: navigator.language,
        platform: navigator.platform,
        referrer: document.referrer,
        currentUrl: window.location.href,
        utmSource: utm.utmSource,
        utmMedium: utm.utmMedium,
        utmCampaign: utm.utmCampaign,
        // Ad click IDs — only included when marketing consent is given
        ...(clickIds && {
          gclid: clickIds.gclid,
          fbclid: clickIds.fbclid,
          msclkid: clickIds.msclkid,
          ttclid: clickIds.ttclid,
          li_fat_id: clickIds.li_fat_id,
          clickIdConsentGiven: true,
          externalConsent: externalConsent() || undefined
        })
        // No canvas/WebGL fingerprinting in any mode.
      };

      const response = await apiFetch('/visitor-identification', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (response.ok) {
        const result = await response.json();
        if (generation !== consentGeneration || !hasStoredAnalyticsConsent()) return null;
        // Cookieless sites: the server skips profiling by design and returns visitor: null.
        if (result.success && !result.visitor) {
          IDENTIFICATION_COMPLETE = true;
          return null;
        }
        if (result.success) {
          VISITOR_ID = result.visitor.visitorId;
          VISITOR_PROFILE = result.visitor;
          IDENTIFICATION_COMPLETE = true;

          // Fire custom event for other scripts to listen to
          window.dispatchEvent(new CustomEvent('cortiq:visitor-identified', {
            detail: result.visitor
          }));

          return result.visitor;
        }
      } else {
        console.warn('CortIQ Visitor identification failed:', await response.text());
      }
    } catch (error) {
      console.error('CortIQ Visitor identification error:', error);
    }

    if (generation === consentGeneration) IDENTIFICATION_COMPLETE = true;
    return null;
  }

  // Wait for visitor identification before tracking
  async function waitForIdentification() {
    if (IDENTIFICATION_COMPLETE) return;

    // Wait max 3 seconds for identification
    const timeout = 3000;
    const start = Date.now();

    while (!IDENTIFICATION_COMPLETE && (Date.now() - start) < timeout) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  // Track event
  async function trackEvent(eventType, contentId, additionalMetadata = {}) {
    if (!hasStoredAnalyticsConsent()) return;
    const generation = consentGeneration;
    // The event is activity when it happens, not when identification finishes.
    const sessionId = touchSession();
    try {
      // Wait for visitor identification
      await waitForIdentification();
      if (generation !== consentGeneration || !hasStoredAnalyticsConsent()) return;

      const storedClickIds = getStoredClickIds();
      const metadata = {
        user_agent: navigator.userAgent,
        referrer: document.referrer,
        device_type: getDeviceType(),
        url: window.location.href,
        visitor_id: VISITOR_ID,
        visitor_type: VISITOR_PROFILE?.visitorType,
        traffic_segment: getTrafficSegment(),
        // Browser time zone (e.g. "Europe/Stockholm"): the server maps it to a country for the
        // Locations tab, so no IP lookup is needed.
        timezone: getTimeZone(),
        session_scope: SESSION_SCOPE,
        // Include click IDs in all events so conversion events carry attribution context
        ...(storedClickIds && { click_ids: storedClickIds }),
        ...(TENANT_ID && { tenant_id: TENANT_ID }),
        ...additionalMetadata
      };

      const payload = {
        company_id: SITE_ID, // Support old config
        site_id: SITE_ID,
        content_type: CONTENT_TYPE,
        content_id: contentId || window.location.pathname,
        event_type: eventType,
        platform: PLATFORM,
        session_id: sessionId,
        visitor_id: VISITOR_ID,
        metadata: metadata,
        timestamp: Date.now()
      };

      const response = await apiFetch('/track-event', {
        method: 'POST',
        headers: API_KEY ? {
          'Authorization': `Bearer ${API_KEY}`,
          'Content-Type': 'application/json'
        } : {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const error = await response.json();
        console.error('CortIQ Tracking error:', error);
        return null;
      }
      return await response.json().catch(function () { return null; });
    } catch (error) {
      console.error('CortIQ Tracking failed:', error);
    }
    return null;
  }

  // Track page view
  function isExcludedPath() {
    const p = window.location.pathname;
    return EXCLUDE_PATHS.some(function (x) { return p.startsWith(x); });
  }

  function trackPageView() {
    // excludePaths (e.g. "/dashboard,/auth") covers page views, including SPA route changes, and every
    // behavioural capture (heatmap clicks/scroll, interactions, forms, content, link counts) checked at
    // capture time. Explicit conversions still record.
    if (isExcludedPath()) return;
    // Lets per-page state (scroll milestones, fired goals) reset on SPA route changes.
    try { window.dispatchEvent(new CustomEvent('cortiq:pageview')); } catch (_) {}
    trackEvent('view', window.location.pathname).then(function (res) {
      if (res) applySessionTimeout(res.session_timeout_minutes);
      if (res) applyReportedChannelConfig(res.reported_channel);
      if (res && Array.isArray(res.goals)) installConversionGoals(res.goals);
    });
  }

  // Self-reported source ("how did you hear about us?"), attribution layer 1.5. Full mode only.
  // The site configures ONE field by name: a <select> or a radio group. On submit, with analytics
  // consent, the tracker reads that field's selected option value, maps it to a category from the
  // fixed list below (trim + lower-case exact match against the site's value list, else 'other')
  // and sends only the category. Text inputs, textareas, contenteditable and any "other, please
  // specify" text field are never read for this. Keep the list equal to
  // supabase/functions/_shared/reported-channel.ts (tests/foundation/reported-channel.test.mjs).
  const REPORTED_CHANNELS = ['organic_search', 'paid_search', 'paid_social', 'social', 'email', 'referral', 'direct',
    'ai_assistant', 'podcast', 'community', 'event', 'colleague_or_friend', 'other'];
  let reportedChannelConfig = null;
  function applyReportedChannelConfig(raw) {
    if (COOKIELESS || !raw || typeof raw.field !== 'string' || !raw.field || !raw.map || typeof raw.map !== 'object') {
      reportedChannelConfig = null;
      return;
    }
    const map = Object.create(null);
    Object.keys(raw.map).forEach(function (k) {
      if (REPORTED_CHANNELS.indexOf(raw.map[k]) >= 0) map[String(k).trim().toLowerCase()] = raw.map[k];
    });
    reportedChannelConfig = { field: raw.field, map: map };
  }
  // The selected option of a single-choice <select>, or a checked radio; disabled or empty = nothing.
  function reportedChoice(el) {
    if (!el || el.disabled) return null;
    if (el.tagName === 'SELECT' && !el.multiple) {
      const opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      return opt && !opt.disabled ? opt.value : null;
    }
    if (el.tagName === 'INPUT' && el.type === 'radio' && el.checked) return el.value;
    return null;
  }
  function readReportedChannel(form) {
    const cfg = reportedChannelConfig;
    if (!cfg || COOKIELESS || !hasInteractionConsent() || !form || !form.elements
        || typeof form.elements.namedItem !== 'function') return null;
    // namedItem also finds fields outside the form tag (form="id"); a radio group comes back as a
    // RadioNodeList. Only a select or radio is ever read from it.
    const named = form.elements.namedItem(cfg.field);
    if (!named) return null;
    const fields = typeof named.length === 'number' && !named.tagName ? named : [named];
    let value = null;
    for (let i = 0; i < fields.length && value === null; i++) value = reportedChoice(fields[i]);
    if (typeof value !== 'string') return null;
    const key = value.trim().toLowerCase();
    if (!key) return null;
    return cfg.map[key] || 'other';
  }

  // Conversion goals from the dashboard (Goals tab). track-event returns the form/click goals
  // with the page-view response; page-visit goals are matched on the server. A hit is reported
  // once per goal per page; the server also counts each goal once per session.
  let conversionGoals = [];
  let goalListenersInstalled = false;
  const firedGoals = new Set();
  function goalMatches(el, selector) {
    try { return !!(el && el.closest && el.closest(selector)); } catch (_) { return false; }
  }
  function fireGoal(goal, form) {
    if (firedGoals.has(goal.id) || !hasInteractionConsent()) return;
    firedGoals.add(goal.id);
    const generation = consentGeneration;
    // A data-wfa-conversion form already sends the category with record-conversion: never twice.
    const reported = goal.type === 'form_submission'
      && !(form && typeof form.hasAttribute === 'function' && form.hasAttribute('data-wfa-conversion'))
      ? readReportedChannel(form) : null;
    if (generation !== consentGeneration || !hasInteractionConsent()) return;
    trackEvent('conversion', window.location.pathname, Object.assign(
      { goal_id: goal.id, goal_type: goal.type }, reported ? { reported_channel: reported } : {}));
  }
  function installConversionGoals(goals) {
    conversionGoals = goals.filter(function (g) { return g && typeof g.id === 'string' && typeof g.selector === 'string'; });
    if (goalListenersInstalled || conversionGoals.length === 0) return;
    goalListenersInstalled = true;
    document.addEventListener('submit', function (e) {
      conversionGoals.forEach(function (g) { if (g.type === 'form_submission' && goalMatches(e.target, g.selector)) fireGoal(g, e.target); });
    }, true);
    document.addEventListener('click', function (e) {
      conversionGoals.forEach(function (g) {
        if ((g.type === 'element_click' || g.type === 'phone_click') && goalMatches(e.target, g.selector)) fireGoal(g);
      });
    }, true);
    window.addEventListener('cortiq:pageview', function () { firedGoals.clear(); });
  }

  // Track clicks on specific elements
  function setupClickTracking() {
    // Click tracking is behavioural — requires analytics consent even in cookieless mode.
    if (!hasInteractionConsent()) {
      deferUntilInteractionConsent(setupClickTracking);
      return;
    }
    document.addEventListener('click', function(e) {
      if (!hasInteractionConsent() || isExcludedPath()) return;
      const target = e.target.closest('[data-wfa-track]');
      if (target) {
        const contentId = target.getAttribute('data-wfa-content-id') || window.location.pathname;
        const eventType = target.getAttribute('data-wfa-event') || 'click';
        trackEvent(eventType, contentId, {
          element: target.tagName.toLowerCase(),
          text: target.textContent.substring(0, 100)
        });
      }
    });
  }

  // SHA-256 hex digest, computed in the browser. Used to hash a submitted email
  // before it ever leaves the page — the raw email is never sent to CortIQ.
  async function sha256Hex(value) {
    const data = new TextEncoder().encode(value.toLowerCase().trim());
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // Record a first-party conversion: writes a conversion_events row (via the site
  // model) with the visitor's paid-click context. Sends only a hashed email.
  async function recordConversion(form, contentId) {
    // Conversion events require analytics consent; email matching additionally
    // requires marketing consent. Cookieless mode does not capture identity.
    if (!hasInteractionConsent()) return;
    if (COOKIELESS) return;
    const generation = consentGeneration;
    // Read on submit, before any await: only the mapped category leaves the page.
    const reportedChannel = readReportedChannel(form);
    try {
      let hashedEmail = null;
      const emailInput = hasMarketingConsent() && form.querySelector('input[type="email"], input[name*="email" i]');
      if (emailInput && emailInput.value) {
        hashedEmail = await sha256Hex(emailInput.value);
      }
      if (generation !== consentGeneration || !hasInteractionConsent()) return;
      if (!hasMarketingConsent()) hashedEmail = null;
      const valueAttr = form.getAttribute('data-wfa-value');
      await apiFetch('/record-conversion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: SITE_ID,
          sessionId: touchSession(),
          // The unified visitor UUID is the reliable key for looking up captured
          // click IDs (gclid) — pass it so the conversion can be attributed.
          visitorId: VISITOR_ID,
          hashedEmail,
          eventName: form.getAttribute('data-wfa-conversion') || 'Conversion',
          eventValue: valueAttr ? Number(valueAttr) : undefined,
          contentId,
          ...(reportedChannel && { reportedChannel }),
          externalConsent: externalConsent() || undefined,
        }),
        keepalive: true,
      });
    } catch (err) {
      console.error('CortIQ conversion recording failed:', err);
    }
  }

  // Track conversions
  function setupConversionTracking() {
    // Conversion interactions require analytics consent at capture time.
    if (!hasInteractionConsent()) {
      deferUntilInteractionConsent(setupConversionTracking);
      return;
    }
    document.addEventListener('submit', function(e) {
      if (!hasInteractionConsent()) return;
      const form = e.target;
      if (form.hasAttribute('data-wfa-conversion')) {
        const contentId = form.getAttribute('data-wfa-content-id') || window.location.pathname;
        const value = parseFloat(form.getAttribute('data-wfa-value') || '0');
        const currency = form.getAttribute('data-wfa-currency') || 'SEK';
        // Behavioral event (tracking_events)…
        trackEvent('conversion', contentId, {
          form_id: form.id || 'unknown',
          ...(value > 0 && { value: value, currency: currency }),
          // record-conversion is skipped in cookieless mode; the server stores the row instead.
          ...(COOKIELESS && { server_record: true })
        });
        // …and the attributable conversion row (conversion_events + Enhanced Conversions).
        recordConversion(form, contentId);
        // …and an e-commerce purchase when a monetary value is declared.
        if (value > 0) trackEcommercePurchase(contentId, value, currency, form.getAttribute('data-wfa-order-id'));
      }
    });
  }

  // Shared core: is there a real, stored analytics-consent record?
  function hasStoredAnalyticsConsent() {
    if (consentOverride) return consentOverride.analytics === true;
    if (window.Cookiebot) return window.Cookiebot.consent?.statistics === true;
    try {
      const stored = localStorage.getItem('site_cookie_consent');
      const saved = stored ? JSON.parse(stored) : null;
      if (saved?.analytics === true && consentUnexpired(saved)) return true;
    } catch (_) { /* Storage or browser capability unavailable. */ }
    if (!hasCortiqOrCookiebotConsent()) return readGoogleConsent()?.analytics === true;
    return false;
  }

  // Google Consent Mode v2 fallback (gtag / Google Tag Manager). Most CMPs (OneTrust,
  // Usercentrics, CookieYes, Didomi …) publish the visitor's choice as
  // gtag('consent', 'default' | 'update', {...}) on window.dataLayer. Used only when
  // neither Cookiebot nor a CortIQ banner record exists: the WordPress plugin also
  // writes Consent Mode but only re-sends analytics_storage on page load, so letting
  // it win would drop a stored marketing grant.
  function hasCortiqOrCookiebotConsent() {
    if (window.Cookiebot) return true;
    try { return localStorage.getItem('site_cookie_consent') !== null; } catch (_) { return false; }
  }
  function readGoogleConsent() {
    const dl = window.dataLayer;
    if (!Array.isArray(dl)) return null;
    const state = {};
    const answer = {}; // what the visitor's tool sent as an update; a default is a setting, not an answer
    let updated = false;
    for (const entry of dl) {
      if (!entry || entry[0] !== 'consent' || !entry[2] || typeof entry[2] !== 'object') continue;
      if (entry[1] === 'update') { Object.assign(state, entry[2]); Object.assign(answer, entry[2]); updated = true; }
      // Region-scoped defaults may not apply to this visitor, and a default never
      // overrides an earlier update.
      else if (entry[1] === 'default' && !updated && !entry[2].region) Object.assign(state, entry[2]);
    }
    if (!state.analytics_storage) return null;
    return {
      analytics: state.analytics_storage === 'granted',
      marketing: state.ad_storage === 'granted' && state.ad_user_data === 'granted',
      answer: answer.analytics_storage ? {
        analytics: answer.analytics_storage === 'granted',
        marketing: answer.ad_storage === 'granted' && answer.ad_user_data === 'granted',
      } : null,
    };
  }
  // The visitor's answer in a consent tool other than CortIQ's banner, sent along with the conversions, purchases
  // and ad clicks it covers: the server has no record of its own for those tools. Only an active answer counts — a
  // Consent Mode default, or Cookiebot before the visitor has chosen, reports nothing.
  function externalConsent() {
    let source = null;
    let answer = null;
    const bot = window.Cookiebot;
    if (bot) {
      // method 'implied' is Cookiebot's automatic consent: no one clicked.
      if (bot.hasResponse === true && (bot.consent?.method === 'explicit' || !bot.consent?.statistics)) {
        source = 'cookiebot';
        answer = { analytics: bot.consent?.statistics === true, marketing: bot.consent?.marketing === true };
      }
    } else if (!hasCortiqOrCookiebotConsent()) {
      source = 'google_consent_mode';
      answer = readGoogleConsent()?.answer;
    }
    if (!answer) return null;
    const analytics = answer.analytics && hasStoredAnalyticsConsent();
    return { source, analytics, marketing: analytics && answer.marketing && hasMarketingConsent() };
  }
  // A change or withdrawal reaches what was reported earlier in the visit; the server adds nothing new for it.
  function reportExternalConsentChange(sessionId) {
    const choice = sessionId && externalConsent();
    if (!choice) return;
    apiFetch('/store-consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        site_id: SITE_ID, session_id: sessionId, page_url: window.location.href, external_consent: choice,
        consent_types: { analytics: choice.analytics, marketing: choice.marketing },
      }),
      keepalive: true,
    }).catch(function () {});
  }

  // Follow later consent updates pushed to the dataLayer (grant and withdrawal).
  function watchGoogleConsent() {
    window.dataLayer = window.dataLayer || [];
    const wrap = () => {
      const dl = window.dataLayer;
      if (!Array.isArray(dl) || dl.push.__cortiq) return;
      const push = dl.push;
      const wrapped = function () {
        const result = push.apply(dl, arguments);
        for (const entry of arguments) {
          if (entry && entry[0] === 'consent' && entry[1] === 'update' && !hasCortiqOrCookiebotConsent()) {
            const g = readGoogleConsent();
            if (g) updateConsent(g);
          }
        }
        return result;
      };
      wrapped.__cortiq = true;
      dl.push = wrapped;
    };
    wrap();
    // GTM replaces dataLayer.push when gtm.js loads; if that happens after this
    // script, re-wrap on top of it (checked for the first minute only).
    let checks = 0;
    const timer = setInterval(() => { wrap(); if (++checks >= 30) clearInterval(timer); }, 2000);
  }

  // Neither cookieless nor an operator flag substitutes for the visitor's choice.
  function hasAnalyticsConsent() {
    return hasStoredAnalyticsConsent();
  }

  // All client-side interaction tracking requires the visitor's analytics choice.
  function hasInteractionConsent() {
    return hasStoredAnalyticsConsent();
  }

  // Attach a one-shot listener that re-runs `setupFn` once analytics consent arrives.
  // Reuses the site-wide `siteConsentUpdated` event emitted by the consent banner.
  function deferUntilInteractionConsent(setupFn) {
    window.addEventListener('siteConsentUpdated', function handler(e) {
      if (e.detail?.analytics) {
        window.removeEventListener('siteConsentUpdated', handler);
        setupFn();
      }
    });
  }

  // Track scroll depth milestones (25%, 50%, 75%, 100%)
  // Content performance: elements marked data-cortiq-content="id" (optional
  // data-cortiq-content-name / -type). One impression per element per page when at least half
  // of it is visible, one click per element per page. Batched; only counts leave the browser.
  function setupContentTracking() {
    if (!hasInteractionConsent()) {
      deferUntilInteractionConsent(setupContentTracking);
      return;
    }
    if (typeof document.querySelectorAll !== 'function') return;
    const SELECTOR = '[data-cortiq-content]';
    const seen = { impression: new Set(), click: new Set() };
    let queue = [];
    let timer = null;

    function describe(el) {
      const id = (el.getAttribute('data-cortiq-content') || '').trim().slice(0, 100);
      if (!id) return null;
      const name = (el.getAttribute('data-cortiq-content-name') || el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      const type = (el.getAttribute('data-cortiq-content-type') || el.tagName.toLowerCase()).slice(0, 50);
      return { id: id, name: name, type: type };
    }
    function flush() {
      timer = null;
      if (!queue.length || !hasInteractionConsent() || isExcludedPath()) { queue = []; return; }
      const items = queue.splice(0, 50);
      const apiKey = API_KEY || SITE_ID;
      try {
        apiFetch('/track-event', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            company_id: SITE_ID, site_id: SITE_ID, session_id: SESSION_ID,
            event_type: 'content', content_type: 'page', content_id: window.location.pathname,
            platform: PLATFORM, metadata: { url: window.location.href, items: items, session_scope: SESSION_SCOPE }, timestamp: Date.now(),
          }),
          keepalive: true,
        }).catch(function () {});
      } catch (_) {}
      if (queue.length) timer = setTimeout(flush, 2000);
    }
    function record(el, action) {
      const d = describe(el);
      if (!d || seen[action].has(d.id) || !hasInteractionConsent()) return;
      seen[action].add(d.id);
      touchSession();
      queue.push({ id: d.id, name: d.name, type: d.type, action: action });
      if (!timer) timer = setTimeout(flush, 2000);
    }

    const io = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(function (entries) {
          entries.forEach(function (e) { if (e.isIntersecting) record(e.target, 'impression'); });
        }, { threshold: 0.5 })
      : null;
    function scan(root) {
      if (!io || !root || typeof root.querySelectorAll !== 'function') return;
      if (root.matches && root.matches(SELECTOR)) io.observe(root);
      root.querySelectorAll(SELECTOR).forEach(function (el) { io.observe(el); });
    }
    scan(document);
    if (typeof MutationObserver !== 'undefined' && document.body) {
      new MutationObserver(function (muts) {
        muts.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); }); });
      }).observe(document.body, { childList: true, subtree: true });
    }
    document.addEventListener('click', function (e) {
      const el = e.target && e.target.closest && e.target.closest(SELECTOR);
      if (el) record(el, 'click');
    }, true);
    window.addEventListener('cortiq:pageview', function () {
      seen.impression.clear(); seen.click.clear();
      if (io) { io.disconnect(); setTimeout(function () { scan(document); }, 0); }
    });
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', function () { if (document.hidden) flush(); });
  }

  function setupScrollTracking() {
    // Scroll tracking is gated both at setup and when each event is captured.
    if (!hasInteractionConsent()) {
      deferUntilInteractionConsent(setupScrollTracking);
      return;
    }

    const milestones = [25, 50, 75, 100];
    const reached = new Set();

    function getScrollDepth() {
      const scrolled = window.scrollY + window.innerHeight;
      const total = Math.max(document.documentElement.scrollHeight, 1);
      return Math.round((scrolled / total) * 100);
    }

    function onScroll() {
      if (!hasInteractionConsent() || isExcludedPath()) return;
      const depth = getScrollDepth();
      for (const m of milestones) {
        if (depth >= m && !reached.has(m)) {
          reached.add(m);
          const siteId = SITE_ID;
          const apiKey = API_KEY || SITE_ID;
          apiFetch('/track-event', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              company_id: siteId,
              site_id: siteId,
              session_id: touchSession(),
              event_type: 'heatmap',
              content_type: 'page',
              content_id: window.location.pathname,
              platform: PLATFORM,
              metadata: {
                url: window.location.href,
                device_type: getDeviceType(),
                interaction_type: 'scroll',
                scroll_depth: m,
                x_coordinate: 0,
                y_coordinate: m,
                grid_x: 0,
                grid_y: m,
                viewport_width: window.innerWidth,
                viewport_height: window.innerHeight,
                session_scope: SESSION_SCOPE,
              },
              timestamp: Date.now(),
            }),
            keepalive: true,
          }).catch(() => {});
        }
      }
    }

    // Reset milestones on SPA navigation
    window.addEventListener('cortiq:pageview', () => reached.clear());

    let ticking = false;
    window.addEventListener('scroll', () => {
      if (!ticking) {
        requestAnimationFrame(() => { onScroll(); ticking = false; });
        ticking = true;
      }
    }, { passive: true });

    // Check on load in case the page is already scrolled
    onScroll();
  }

  // Handle SPA navigation (for frameworks like React, Vue, etc.)
  let lastPath = window.location.pathname;
  function checkPathChange() {
    const currentPath = window.location.pathname;
    if (currentPath !== lastPath) {
      lastPath = currentPath;
      trackPageView();
    }
  }

  // Monitor for route changes (works with History API)
  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;

  history.pushState = function(...args) {
    originalPushState.apply(this, args);
    checkPathChange();
  };

  history.replaceState = function(...args) {
    originalReplaceState.apply(this, args);
    checkPathChange();
  };

  window.addEventListener('popstate', checkPathChange);

  // Public API
  window.CortIQ = window.WFATracker = {
    version: CORTIQ_VERSION,
    track: trackEvent,
    trackView: trackPageView,
    trackClick: (contentId, metadata) => trackEvent('click', contentId, metadata),
    trackConversion: (contentId, metadata) => trackEvent('conversion', contentId, metadata),
    getSessionId: () => SESSION_ID,
    getVisitorId: () => VISITOR_ID,
    getVisitorProfile: () => VISITOR_PROFILE,
    identify: identifyVisitor
  };

  // Aggregate per-link counter. No identity is sent, but consent is still required
  // for this client-side interaction measurement. Query/hash are stripped.
  function linkDestination(anchor) {
    try {
      const u = new URL(anchor.href, window.location.origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return (u.host + u.pathname).slice(0, 200);
    } catch (_) { return ''; }
  }

  function setupAggregateLinkCounter() {
    document.addEventListener('click', function (e) {
      if (!hasInteractionConsent() || isExcludedPath()) return;
      if (e.target.closest && e.target.closest('#crtq-consent-banner, #crtq-consent-settings')) return;
      const el = e.target.closest && e.target.closest('a[href], button, [role="button"]');
      if (!el) return;
      const isAnchor = el.tagName === 'A' && el.getAttribute('href');
      const label = (el.textContent || '').trim().slice(0, 200);
      const linkKind = isAnchor ? 'link' : 'button';
      const linkKey = isAnchor ? linkDestination(el) : label;
      if (!linkKey) return;

      const payload = {
        siteId: SITE_ID,
        pagePath: window.location.pathname, // no search, no hash
        linkKind: linkKind,
        linkKey: linkKey,
        linkLabel: label,
        deviceType: getDeviceType()
      };

      try {
        const apiKey = API_KEY || SITE_ID;
        apiFetch('/link-click-counter', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: true // survive the navigation the click may trigger
        }).catch(function () {});
      } catch (_) { /* Storage or browser capability unavailable. */ }
    }, true); // capture phase: fire before navigation
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Consent-gated analytics features (require the visitor's analytics choice)
  // ─────────────────────────────────────────────────────────────────────────

  // 'authenticated' vs 'public' segment, based on the operator's authPath.
  function getTrafficSegment() {
    return window.location.pathname.startsWith(AUTH_PATH) ? 'authenticated' : 'public';
  }

  // Click heatmap — x/y coordinates + grid position. Behavioural: consent-gated.
  function setupClickHeatmap() {
    if (!hasInteractionConsent()) { deferUntilInteractionConsent(setupClickHeatmap); return; }
    let last = 0;
    document.addEventListener('click', function (e) {
      if (!hasInteractionConsent() || isExcludedPath()) return;
      const now = Date.now();
      if (now - last < 100) return;
      last = now;
      const t = e.target;
      if (t && t.closest && t.closest('#crtq-consent-banner, #crtq-consent-settings, [data-cortiq-banner], [id*="cookie"], [id*="consent"]')) return;
      const apiKey = API_KEY || SITE_ID;
      const vw = window.innerWidth, vh = window.innerHeight;
      const x = Math.round(e.pageX), y = Math.round(e.pageY);
      try {
        apiFetch('/track-event', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            company_id: SITE_ID, site_id: SITE_ID, content_type: 'page',
            content_id: window.location.pathname, event_type: 'heatmap', platform: PLATFORM,
            session_id: touchSession(),
            metadata: {
              url: window.location.href, device_type: getDeviceType(),
              x_coordinate: x, y_coordinate: y, viewport_width: vw, viewport_height: vh,
              grid_x: Math.round(x / Math.max(document.documentElement.scrollWidth, vw) * 100),
              grid_y: Math.round(y / Math.max(document.documentElement.scrollHeight, vh) * 100),
              interaction_type: 'click', is_touch_device: 'ontouchstart' in window,
              user_agent: navigator.userAgent,
              session_scope: SESSION_SCOPE,
            },
            timestamp: Date.now(),
          }),
          keepalive: true,
        }).catch(function () {});
      } catch (_) { /* Storage or browser capability unavailable. */ }
    }, { passive: true });
  }

  // General interaction classification (nav / button / link / element clicks).
  function setupInteractionTracking() {
    if (!hasInteractionConsent()) { deferUntilInteractionConsent(setupInteractionTracking); return; }
    let lastKey = '', lastTime = 0;
    document.addEventListener('click', function (e) {
      if (!hasInteractionConsent() || isExcludedPath()) return;
      const el = e.target && e.target.closest && e.target.closest('a, button, [role="button"], nav *, [data-wfa-track]');
      // Form controls are skipped: a search box in the nav would otherwise send what the visitor typed.
      if (!el || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      const key = (el.id || el.className || el.tagName) + (el.textContent || '').trim().slice(0, 30);
      const now = Date.now();
      if (key === lastKey && now - lastTime < 500) return;
      lastKey = key; lastTime = now;
      const inNav = !!(el.closest && el.closest('nav, header, [role="navigation"], .menu, .nav, #menu, #nav, .navbar, .navigation'));
      const isBtn = el.tagName === 'BUTTON' || el.type === 'submit' || el.type === 'button';
      const type = inNav ? 'nav_navigation' : isBtn ? 'button_click' : el.tagName === 'A' ? 'link_click' : 'element_click';
      trackEvent('interaction', window.location.pathname, {
        interaction_type: type,
        element_text: (el.textContent || '').trim().slice(0, 100),
        element_id: el.id || null,
        element_class: (typeof el.className === 'string' ? el.className : '').slice(0, 100) || null,
        element_tag: el.tagName.toLowerCase(),
        href: el.href || null,
      });
    }, { passive: true });
  }

  // Form journey analytics — per-field focus time, error counts, completion vs
  // abandonment. This function never reads field values. Field values the tracker reads
  // elsewhere: the site-configured "how did you hear about us" select/radio (readReportedChannel,
  // mapped to a category, analytics consent) and the email field in recordConversion (hashed in
  // the browser, marketing consent only). Behavioural: consent-gated.
  function setupFormAnalytics() {
    if (!hasInteractionConsent()) { deferUntilInteractionConsent(setupFormAnalytics); return; }
    function formKey(form) {
      const s = (form.action || '') + (form.id || '') + Array.from(document.forms).indexOf(form);
      return 'form_' + Math.abs(s.split('').reduce(function (a, c) { return Math.imul(31, a) + c.charCodeAt(0) | 0; }, 0)).toString(36);
    }
    function formType(form) {
      return form.classList.contains('wpcf7-form') ? 'contact_form_7'
        : form.id && form.id.includes('gform') ? 'gravity_forms'
        : form.classList.contains('checkout') || form.classList.contains('woocommerce-checkout') ? 'woocommerce_checkout'
        : form.getAttribute('data-cortiq-form-type') || 'custom';
    }
    const sessions = new Map();
    function send(id, s, status) {
      if (isExcludedPath()) return;
      const dur = Math.round((Date.now() - s.startTime) / 1000);
      const fields = Array.from(s.fields.entries()).map(function (e) {
        return { field_name: e[0], field_label: e[1].label, focus_time_ms: e[1].focusTotal, errors: e[1].errors };
      });
      const apiKey = API_KEY || SITE_ID;
      try {
        apiFetch('/track-event', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            // A submit is activity; an abandonment on page hide is not.
            company_id: SITE_ID, site_id: SITE_ID, session_id: status === 'completed' ? touchSession() : SESSION_ID,
            event_type: 'form_session', content_type: 'form', content_id: id,
            metadata: { form_id: id, form_name: s.formName, form_type: s.formType, status: status, session_scope: SESSION_SCOPE,
              duration_seconds: dur, fields_completed: s.fields.size, total_fields: s.totalFields, field_data: fields },
            timestamp: Date.now(),
          }),
          keepalive: true,
        }).catch(function () {});
      } catch (_) { /* Storage or browser capability unavailable. */ }
    }
    function attach(form) {
      const id = formKey(form);
      const name = form.getAttribute('data-cortiq-form-name') || form.id || (form.className || '').split(' ')[0] || 'form';
      const type = formType(form);
      const inputs = Array.from(form.elements).filter(function (el) {
        return el.name && el.type !== 'hidden' && el.type !== 'submit' && el.type !== 'button';
      });
      inputs.forEach(function (input) {
        input.addEventListener('focus', function () {
          if (!sessions.has(id)) sessions.set(id, { startTime: Date.now(), formName: name, formType: type, fields: new Map(), totalFields: inputs.length });
          const sess = sessions.get(id);
          if (sess.fields.has(input.name)) { sess.fields.get(input.name).focusStart = Date.now(); }
          else {
            const label = input.id ? document.querySelector('label[for="' + input.id + '"]') : null;
            sess.fields.set(input.name, { focusStart: Date.now(), focusTotal: 0, errors: 0, label: (label ? label.textContent : input.name || '').slice(0, 60) });
          }
        });
        input.addEventListener('blur', function () {
          const sess = sessions.get(id);
          if (sess) { const f = sess.fields.get(input.name); if (f && f.focusStart) { f.focusTotal += Date.now() - f.focusStart; f.focusStart = null; } }
        });
        input.addEventListener('invalid', function () {
          const sess = sessions.get(id);
          if (sess && sess.fields.has(input.name)) sess.fields.get(input.name).errors++;
        });
      });
      form.addEventListener('submit', function () {
        const sess = sessions.get(id);
        if (sess) { send(id, sess, 'completed'); sessions.delete(id); }
      });
    }
    Array.from(document.forms || []).forEach(attach);
    if (typeof MutationObserver !== 'undefined' && document.body) {
      const mo = new MutationObserver(function (muts) {
        muts.forEach(function (m) {
          m.addedNodes.forEach(function (n) {
            if (n.nodeType === 1) {
              const forms = n.tagName === 'FORM' ? [n] : Array.from(n.querySelectorAll('form'));
              forms.forEach(function (f) { if (!sessions.has(formKey(f))) attach(f); });
            }
          });
        });
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
    function abandon() { sessions.forEach(function (s, id) { send(id, s, 'abandoned'); }); sessions.clear(); }
    document.addEventListener('visibilitychange', function () { if (document.hidden) abandon(); });
    window.addEventListener('pagehide', abandon);
  }

  // Conversions signalled from embedded widgets/iframes via postMessage.
  function setupPostMessageConversions() {
    if (!hasInteractionConsent()) { deferUntilInteractionConsent(setupPostMessageConversions); return; }
    window.addEventListener('message', function (e) {
      if (!hasInteractionConsent()) return;
      if (!e.data || typeof e.data !== 'object') return;
      const type = (e.data.type || e.data.event || '').replace(/^cortiq:/, '');
      const tenant = e.data.tenantId || e.data.companyId || TENANT_ID || null;
      const formIdVal = e.data.formId || e.data.form_id || null;
      // SentriSK forms run in a cross-origin iframe and announce a submit with
      // { type: 'sentrisk-form-submitted', formConfigId }. Only trusted from sentrisk.se.
      if (type === 'sentrisk-form-submitted') {
        if (!/^https:\/\/(www\.)?sentrisk\.se$/.test(e.origin || '')) return;
        const sentriskId = typeof e.data.formConfigId === 'string' ? e.data.formConfigId.slice(0, 64) : null;
        trackEvent('conversion', window.location.pathname, { conversion_type: 'form_submit', form_provider: 'sentrisk', ...(sentriskId && { form_id: 'sentrisk_' + sentriskId }), ...(tenant && { tenant_id: tenant }) });
      } else if (type === 'formSubmit') trackEvent('conversion', window.location.pathname, { conversion_type: 'form_submit', ...(formIdVal && { form_id: formIdVal }), ...(tenant && { tenant_id: tenant }) });
      else if (type === 'login') trackEvent('conversion', window.location.pathname, { conversion_type: 'login', ...(tenant && { tenant_id: tenant }) });
      else if (type === 'leadCreated') trackEvent('conversion', window.location.pathname, { conversion_type: 'lead_created', ...(tenant && { tenant_id: tenant }) });
    });
  }

  // E-commerce purchase — fired from data-wfa-value conversions. The server counts an order id once: pass the shop's
  // own id in data-wfa-order-id. Without it, the same item and amount in the same visit is one order.
  function trackEcommercePurchase(id, value, currency, orderId) {
    try {
      const session = touchSession();
      apiFetch('/ecommerce-tracking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: SITE_ID, sessionId: session, eventType: 'purchase',
          orderId: String(orderId || ['cq', session, value, currency, id].join('_')).slice(0, 200), currency: currency || 'SEK', total: value,
          items: [{ id: id, name: id, price: value, quantity: 1 }],
          externalConsent: externalConsent() || undefined,
        }),
        keepalive: true,
      }).catch(function () {});
    } catch (_) { /* Storage or browser capability unavailable. */ }
  }

  // Click-based conversions (non-form elements marked data-wfa-conversion).
  // Form-submit conversions are handled in setupConversionTracking.
  function setupClickConversions() {
    if (!hasInteractionConsent()) { deferUntilInteractionConsent(setupClickConversions); return; }
    document.addEventListener('click', function (e) {
      if (!hasInteractionConsent()) return;
      const el = e.target && e.target.closest && e.target.closest('[data-wfa-conversion]');
      if (el && el.tagName !== 'FORM') {
        const contentId = el.getAttribute('data-wfa-content-id') || window.location.pathname;
        const value = parseFloat(el.getAttribute('data-wfa-value') || '0');
        const currency = el.getAttribute('data-wfa-currency') || 'SEK';
        trackEvent('conversion', contentId, { ...(value > 0 && { value: value, currency: currency }), server_record: true });
        if (value > 0) trackEcommercePurchase(contentId, value, currency, el.getAttribute('data-wfa-order-id'));
      }
    });
  }

  // Session duration on tab-hide / page-hide. Behavioural: consent-gated.
  function setupSessionEndTracking() {
    if (!hasInteractionConsent()) { deferUntilInteractionConsent(setupSessionEndTracking); return; }
    const startedAt = Date.now();
    let sent = false;
    function endSession() {
      if (sent) return;
      sent = true;
      const dur = Math.round((Date.now() - startedAt) / 1000);
      if (dur < 1) return;
      const apiKey = API_KEY || SITE_ID;
      try {
        apiFetch('/track-event', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            company_id: SITE_ID, site_id: SITE_ID, session_id: SESSION_ID,
            event_type: 'session_end', content_type: 'page', content_id: window.location.pathname,
            metadata: { duration_seconds: dur, session_scope: SESSION_SCOPE }, timestamp: Date.now(),
          }),
          keepalive: true,
        }).catch(function () {});
      } catch (_) { /* Storage or browser capability unavailable. */ }
    }
    document.addEventListener('visibilitychange', function () { if (document.hidden) endSession(); else sent = false; });
    window.addEventListener('pagehide', endSession);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Client-side bot-detection layer. Reading navigator/screen properties and
  // loading the canary pixel is access to the visitor's device (LEK 9:28 /
  // ePrivacy Art. 5.3, EDPB Guidelines 2/2023), so it starts only after
  // analytics consent, like every other part of this script. Crawlers that never
  // run JavaScript are measured server-side instead (cortiq-server adapters ->
  // server-hit), which needs no client code at all. Sends bot signatures and
  // coarse capability signals for a single page context (SECURITY_SESSION_ID,
  // in-memory). No cross-visit identity is written to the visitor's device.
  // trackAISearch below measures human AI referrals and is NOT part
  // of this layer: startAnalytics() calls it only after analytics consent.
  // ─────────────────────────────────────────────────────────────────────────

  const AI_BOT_UA = {
    GPTBot: 'openai_gptbot', 'ChatGPT-User': 'openai_chatgpt_user', 'OAI-SearchBot': 'openai_searchbot',
    ClaudeBot: 'anthropic_claudebot', 'Claude-User': 'anthropic_claude_user', 'anthropic-ai': 'anthropic_ai',
    PerplexityBot: 'perplexity_bot', 'Perplexity-User': 'perplexity_user',
    Googlebot: 'google_googlebot', GoogleOther: 'google_other', 'Google-Extended': 'google_extended',
    bingbot: 'microsoft_bingbot', BingPreview: 'microsoft_bingpreview', adidxbot: 'microsoft_adidxbot',
    FacebookBot: 'meta_facebookbot', DuckDuckBot: 'duckduckgo', YandexBot: 'yandex', Bytespider: 'bytedance',
    AhrefsBot: 'ahrefs', SemrushBot: 'semrush', HeadlessChrome: 'headless_chrome', Playwright: 'playwright',
    Puppeteer: 'puppeteer', PhantomJS: 'phantomjs', Selenium: 'selenium',
  };
  function detectKnownAgent(ua) { for (const k in AI_BOT_UA) if (ua.indexOf(k) !== -1) return AI_BOT_UA[k]; return null; }

  // Same hosts and utm_source prefixes as builtin_segment_match (20261110000001_ai_referral_hosts.sql).
  // Hosts match exactly or as a subdomain, so bayou.com is not you.com; sources match as a prefix,
  // so "mail" or "email" no longer count as AI.
  const AI_REFERRER = {
    'chat.openai.com': 'chatgpt', 'chatgpt.com': 'chatgpt', 'perplexity.ai': 'perplexity',
    'claude.ai': 'claude', 'gemini.google.com': 'gemini', 'bard.google.com': 'gemini',
    'copilot.microsoft.com': 'copilot', 'you.com': 'you', 'phind.com': 'phind',
  };
  const AI_SOURCE = /^(chatgpt|openai|perplexity|claude|gemini|bard|copilot|phind)/;
  function detectAIReferrer() {
    const ref = document.referrer;
    if (ref) {
      try {
        const h = new URL(ref).hostname.toLowerCase();
        for (const k in AI_REFERRER) if (h === k || h.slice(-(k.length + 1)) === '.' + k) return AI_REFERRER[k];
      } catch (_) {}
    }
    const src = (new URLSearchParams(window.location.search).get('utm_source') || '').toLowerCase();
    return AI_SOURCE.test(src) ? 'other_ai' : null;
  }

  function getBotSignals() {
    const ua = navigator.userAgent;
    return {
      webdriver: !!navigator.webdriver,
      headless: /HeadlessChrome|HeadlessFirefox/.test(ua),
      noPlugins: navigator.plugins.length === 0,
      noChromeRuntime: !window.chrome || !window.chrome.runtime,
      noNotifications: typeof Notification === 'undefined',
      noSpeech: typeof SpeechSynthesis === 'undefined',
      singleLanguage: !navigator.languages || navigator.languages.length <= 1,
      noDeviceMemory: navigator.deviceMemory === undefined,
      lowCores: navigator.hardwareConcurrency !== undefined && navigator.hardwareConcurrency <= 2,
      zeroScreen: screen.width === 0 || screen.height === 0,
      defaultScreen: screen.width === 800 && screen.height === 600,
      noColorDepth: screen.colorDepth < 24,
    };
  }

  // Coarse agent signature for bot classification only (UA/hardware/screen/lang).
  // Not a canvas/WebGL fingerprint and not persisted — a security signal, not identity.
  function getAgentFingerprint() {
    const parts = [navigator.userAgent, navigator.hardwareConcurrency || 'n/a', navigator.platform || 'unknown',
      screen.width + 'x' + screen.height + '@' + screen.colorDepth, (navigator.languages || []).join(',') || 'none',
      navigator.plugins ? navigator.plugins.length : 'n/a', navigator.webdriver ? '1' : '0'].join('|');
    let h = 0;
    for (let i = 0; i < parts.length; i++) { h = (h << 5) - h + parts.charCodeAt(i); h = h & h; }
    return 'agfp_' + Math.abs(h).toString(36);
  }

  function trackAISearch() {
    const platform = detectAIReferrer();
    if (!platform) return false;
    const p = new URLSearchParams(window.location.search);
    try {
      apiFetch('/ai-search-tracker', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: SITE_ID, sessionId: SECURITY_SESSION_ID, userHash: SECURITY_SESSION_ID, aiPlatform: platform,
          referrer: document.referrer, userAgent: navigator.userAgent, url: window.location.href,
          pageTitle: document.title, deviceType: getDeviceType(), landedAt: new Date().toISOString(),
          utm_source: p.get('utm_source'), utm_medium: p.get('utm_medium'), utm_campaign: p.get('utm_campaign'),
          utm_term: p.get('utm_term'), utm_content: p.get('utm_content'),
        }), keepalive: true,
      }).catch(function () {});
    } catch (_) { /* Storage or browser capability unavailable. */ }
    const start = Date.now();
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      if (!hasAnalyticsConsent()) return;
      const secs = Math.round((Date.now() - start) / 1000);
      try {
        apiFetch('/ai-search-tracker', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ siteId: SITE_ID, sessionId: SECURITY_SESSION_ID, update: { sessionDuration: secs, engaged: secs > 10, bounce: secs < 10 } }),
          keepalive: true,
        }).catch(function () {});
      } catch (_) { /* Storage or browser capability unavailable. */ }
    }
    document.addEventListener('visibilitychange', function () { if (document.hidden) finish(); });
    window.addEventListener('pagehide', finish);
    return true;
  }

  // Plain-text keepalive fetch instead of sendBeacon: no CORS preflight, no cookies, and a
  // blocked Worker falls back to the direct endpoint (sendBeacon could not detect that).
  function postBotEvent(payload) {
    apiFetch('/ai-bot-tracker', { method: 'POST', body: payload, keepalive: true }).catch(function () {});
  }


  function runBotProbe() {
    const ua = navigator.userAgent;
    const known = detectKnownAgent(ua);
    const signals = getBotSignals();
    const capScore = Object.values(signals).filter(Boolean).length;
    // Only automation evidence counts. The soft signals (no plugins, no chrome.runtime,
    // no deviceMemory, one language, no Notification) are normal in Safari and Firefox —
    // iOS Safari scores 5+ on them, so a capScore threshold logged every iPhone as a bot.
    const automated = signals.webdriver || signals.headless || signals.zeroScreen || signals.defaultScreen;
    if (!known && !automated) return; // looks like a real browser — no probe, no canary
    const fp = getAgentFingerprint();
    let depth = 1;
    try { depth = parseInt(sessionStorage.getItem('_ciq_adp') || '0') + 1; sessionStorage.setItem('_ciq_adp', depth); } catch (_) {}
    const t0 = performance.now();
    const payload = JSON.stringify({
      siteId: SITE_ID, url: window.location.href, referrer: document.referrer || null, userAgent: ua,
      sessionId: SECURITY_SESSION_ID, agentFingerprint: fp, agentType: known || 'unknown_agent', pageDepth: depth,
      probeData: { jsExecuted: true, signals: signals, capScore: capScore, isLikelyBot: true, knownAgent: known !== null, renderMs: Math.round(performance.now() - t0) },
    });
    try {
      postBotEvent(payload);
    } catch (_) { /* Storage or browser capability unavailable. */ }
    // Canary only for suspected bots: a canary fetched by a normal consented visitor
    // would be logged (and alerted) as scraping.
    try { setupCanary(); } catch (_) {}
    setTimeout(function () {
      const rms = Math.round(performance.now() - t0);
      if (rms < 200) postBotEvent(JSON.stringify({ siteId: SITE_ID, sessionId: SECURITY_SESSION_ID, agentFingerprint: fp, update: { renderMs: rms, fastRender: true } }));
    }, 500);
  }

  function reportHoneypot(trigger) {
    if (!hasAnalyticsConsent()) return;
    try {
      const payload = JSON.stringify({ siteId: SITE_ID, url: window.location.href, referrer: document.referrer || null, userAgent: navigator.userAgent, sessionId: SECURITY_SESSION_ID, probeData: { jsExecuted: true, signals: { honeypotTriggered: true, honeypotTrigger: trigger, webdriver: navigator.webdriver === true, headless: /HeadlessChrome/.test(navigator.userAgent) } } });
      postBotEvent(payload);
    } catch (_) { /* Storage or browser capability unavailable. */ }
  }

  function setupHoneypot() {
    if (!document.body || document.getElementById('_ciq_trap')) return;
    const box = document.createElement('div');
    box.id = '_ciq_trap'; box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;';
    const a = document.createElement('a');
    a.href = '#'; a.tabIndex = -1; a.setAttribute('aria-hidden', 'true'); a.textContent = 'Contact us';
    a.addEventListener('click', function (e) { e.preventDefault(); reportHoneypot('honeypot_click'); });
    a.addEventListener('focus', function () { reportHoneypot('honeypot_focus'); });
    box.appendChild(a); document.body.appendChild(box);
  }

  function canaryToken() {
    const ts = Math.floor(Date.now() / 1000).toString(36);
    const rnd = Math.random().toString(36).substring(2, 10);
    const raw = SITE_ID.substring(0, 8) + ':' + ts + ':' + rnd;
    return btoa(raw).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  function setupCanary() {
    if (!document.body) return;
    const token = canaryToken();
    const img = document.createElement('img');
    img.src = API_URL + '/canary-tracker/' + token + '?v=px&s=' + encodeURIComponent(SITE_ID);
    img.id = '_ciq_canary_px';
    img.width = 1; img.height = 1; img.alt = ''; img.setAttribute('aria-hidden', 'true');
    img.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;';
    document.body.appendChild(img);
    const a = document.createElement('a');
    a.href = API_URL + '/canary-tracker/' + token + '?v=lk&s=' + encodeURIComponent(SITE_ID);
    a.id = '_ciq_canary_lk';
    a.tabIndex = -1; a.setAttribute('aria-hidden', 'true');
    a.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;';
    a.textContent = 'Site resources';
    document.body.appendChild(a);
  }

  function startSecurityLayer() {
    if (securityStarted) return;
    if (EXCLUDE_IFRAMES && window.self !== window.top) return;
    if (isExcludedPath()) return;
    securityStarted = true;
    try { runBotProbe(); } catch (_) {}
    try { setupHoneypot(); } catch (_) {}
  }

  // Revocation: remove the traps so nothing more is reported from this page.
  function stopSecurityLayer() {
    securityStarted = false;
    for (const id of ['_ciq_trap', '_ciq_canary_px', '_ciq_canary_lk']) {
      try { const el = document.getElementById(id); if (el && el.parentNode) el.parentNode.removeChild(el); } catch (_) {}
    }
  }

  // Run the analytics pipeline (visitor identification, pageview, interaction
  // tracking). Only called once analytics consent is present.
  async function startAnalytics() {
    if (analyticsStarted || !hasAnalyticsConsent()) return;
    analyticsStarted = true;
    const generation = consentGeneration;
    touchSession();
    // Cookieless skips visitor identification; it does not bypass consent.
    if (!COOKIELESS) {
      await identifyVisitor();
    } else {
      IDENTIFICATION_COMPLETE = true;
    }
    if (generation !== consentGeneration || !hasAnalyticsConsent()) return;
    startSecurityLayer();
    trackPageView();
    // AI-referral measurement (a human arriving from ChatGPT/Perplexity/…) is visitor
    // analytics, not security: it only runs after consent, once per page load. It goes to
    // ai-search-tracker only — never to the bot endpoint, where it would count as a bot.
    if (!aiReferralTracked) {
      aiReferralTracked = true;
      try { trackAISearch(); } catch (_) {}
    }
    if (!listenersInstalled) {
      listenersInstalled = true;
      setupAggregateLinkCounter();
      setupClickTracking();
      setupConversionTracking();
      setupScrollTracking();
      setupContentTracking();
      setupClickHeatmap();
      setupInteractionTracking();
      setupFormAnalytics();
      setupPostMessageConversions();
      setupClickConversions();
      setupSessionEndTracking();
    }
  }

  function updateConsent(choice) {
    // A revocation must win over any stale stored/CMP choice, including while an
    // identification request or email hash is pending.
    const before = consentOverride;
    consentOverride = { analytics: choice?.analytics === true, marketing: choice?.marketing === true };
    // Less than before, or a refusal while an earlier page of the visit had consent.
    if (!consentOverride.analytics || (before?.marketing && !consentOverride.marketing)) {
      let sessionId = SESSION_ID;
      try { sessionId = sessionId || sessionStorage.getItem('cortiq_session_id'); } catch (_) { /* Storage or browser capability unavailable. */ }
      reportExternalConsentChange(sessionId);
    }
    if (!consentOverride.marketing || !consentOverride.analytics) {
      try { sessionStorage.removeItem('cortiq_click_ids'); } catch (_) { /* Storage or browser capability unavailable. */ }
    }
    if (!consentOverride.analytics) {
      consentGeneration++;
      analyticsStarted = false;
      SESSION_ID = null;
      MEMORY_SESSION_ID = null;
      MEMORY_SESSION_EXPIRES = 0;
      LAST_ACTIVITY = 0;
      VISITOR_ID = null;
      VISITOR_PROFILE = null;
      IDENTIFICATION_COMPLETE = false;
      try {
        sessionStorage.removeItem('cortiq_session_id');
        sessionStorage.removeItem(SESSION_EXPIRES_KEY);
        sessionStorage.removeItem('_ciq_adp'); // bot-probe page counter
      } catch (_) { /* Storage or browser capability unavailable. */ }
      stopSecurityLayer();
      return;
    }
    startAnalytics();
  }

  // Keep listening after the first grant so revocation and re-grant work too.
  async function initialize() {
    window.addEventListener('siteConsentUpdated', e => updateConsent(e.detail));
    const updateCookiebot = () => updateConsent({
      analytics: window.Cookiebot?.consent?.statistics,
      marketing: window.Cookiebot?.consent?.marketing,
    });
    window.addEventListener('CookiebotOnConsentReady', updateCookiebot);
    window.addEventListener('CookiebotOnAccept', updateCookiebot);
    window.addEventListener('CookiebotOnDecline', updateCookiebot);
    watchGoogleConsent();
    if (hasAnalyticsConsent()) startAnalytics();
  }

  // Start initialization
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }

})();
