// Spec 2026-12-02 §6.1–§6.2: one cookie registry; Tracking Check's vendor cookie lists are read from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COOKIE_REGISTRY, cookieEntry, cookieCategory, cookiePatterns, cookieKey } from '../../supabase/functions/_shared/cookie-registry.ts';
import { TRACKING_VENDORS, vendorById, vendorForName } from '../../supabase/functions/_shared/tracking-vendors.ts';

const DAY = 86400;

test("every vendor's cookie list is exactly its registry entries, same RegExp objects, same order", () => {
  for (const v of TRACKING_VENDORS) {
    const fromRegistry = COOKIE_REGISTRY.filter((e) => e.vendorId === v.id).map((e) => e.pattern);
    assert.equal(v.cookies.length, fromRegistry.length, v.id);
    v.cookies.forEach((re, i) => assert.strictEqual(re, fromRegistry[i], `${v.id} pattern ${i}`));
  }
});

test('every registry vendor id exists and the entry category equals the vendor category', () => {
  for (const e of COOKIE_REGISTRY) {
    if (e.vendorId === null) { assert.ok(e.provider, `${e.pattern} without vendor needs a provider`); continue; }
    const v = vendorById(e.vendorId);
    assert.ok(v, `${e.vendorId} missing from tracking-vendors.ts`);
    assert.equal(e.category, v.category, String(e.pattern));
  }
});

test('purposes follow the category and every entry is a cookie_or_storage method', () => {
  const expected = { analytics: ['statistics'], marketing: ['ad_measurement', 'ad_personalization'], necessary: [], preferences: [] };
  for (const e of COOKIE_REGISTRY) {
    assert.deepEqual([...e.purposes], expected[e.category], String(e.pattern));
    assert.equal(e.method, 'cookie_or_storage');
  }
});

test('documented lifetimes carry a source URL and a checked date', () => {
  for (const e of COOKIE_REGISTRY) {
    if (!e.documented) continue;
    assert.match(e.documented.source, /^https:\/\//, String(e.pattern));
    assert.match(e.documented.checked, /^\d{4}-\d{2}-\d{2}$/, String(e.pattern));
    assert.ok(e.documented.seconds === 'session' || e.documented.seconds > 0, String(e.pattern));
  }
  assert.equal(cookieEntry('_ga').documented.seconds, 730 * DAY);
  assert.equal(cookieEntry('_ga').renewedOnActivity, true);
  assert.equal(cookieEntry('_ga_TEST123456').documented.seconds, 730 * DAY);
  assert.equal(cookieEntry('_gcl_aw').documented.seconds, 90 * DAY);
  assert.equal(cookieEntry('_gcl_gb').documented, null, 'only _gcl_au/_aw/_dc are documented at 90 days');
  assert.equal(cookieEntry('_fbc').documented.seconds, 90 * DAY);
  assert.equal(cookieEntry('_fbp').documented, null, 'Meta documents no _fbp lifetime');
  assert.equal(cookieEntry('IDE').documented, null, 'IDE varies by region');
});

test('one sample name per vendor resolves to the same vendor as before the move', () => {
  const samples = {
    _ga: 'ga4', YSC: 'youtube', _gcl_au: 'google-ads', __hstc: 'hubspot', _fbp: 'meta', li_fat_id: 'linkedin',
    _rdt_uuid: 'reddit', _uetsid: 'microsoft-ads', _clck: 'clarity', _extellio_id: 'extellio', RT: 'akamai-mpulse',
    s_vi: 'adobe-analytics', kndctr_X_identity: 'adobe-edge', AMCV_X: 'adobe-ecid', mbox: 'adobe-target',
    demdex: 'adobe-audience-manager', _cs_id: 'contentsquare', _hjSessionUser_1: 'hotjar', optimizelyEndUserId: 'optimizely',
    cortiq_session_id: 'cortiq', _lfa: 'leadfeeder', _zitok: 'zoominfo', izcid: 'inzynk', _ttp: 'tiktok-pixel',
    _pin_unauth: 'pinterest-pixel', _scid: 'snap-pixel', personalization_id: 'x-pixel', cto_bundle: 'criteo',
    _vwo_uuid: 'vwo', om_user_token: '1mind', wistia: 'wistia', vuid: 'vimeo', 'cookieyes-consent': 'cookieyes',
    CookieConsent: 'cookiebot', OptanonConsent: 'onetrust', cmplz_banner: 'complianz',
    'Dynamicweb.CookieOptInLevel': 'dynamicweb', uc_settings: 'usercentrics', CookieInformationConsent: 'cookie-information',
    _GRECAPTCHA: 'recaptcha',
  };
  for (const [name, id] of Object.entries(samples)) {
    assert.equal(cookieEntry(name)?.vendorId, id, name);
    assert.equal(vendorForName(name)?.id, id, name);
  }
});

test('Review Focus 1: a name matching two patterns takes the first entry in registry order', () => {
  // /^heatmap_/ (CortIQ, analytics) comes before any other heatmap pattern, as in Tracking Check's vendor order.
  assert.equal(cookieEntry('heatmap_session').vendorId, 'cortiq');
  assert.equal(cookieCategory('heatmap_session'), 'analytics');
  // Minor 3: the cookie that stores the consent choice is listed before /^heatmap_/ and is necessary, like CMP cookies.
  assert.equal(cookieEntry('heatmap_consent').vendorId, null);
  assert.equal(cookieEntry('heatmap_consent').provider, 'CortIQ');
  assert.equal(cookieCategory('heatmap_consent'), 'necessary');
  // The specific documented _gcl_ entry comes before the generic one.
  assert.equal(cookieEntry('_gcl_dc').documented.seconds, 90 * DAY);
});

test('Review Focus 2: an unknown cookie is null, never necessary', () => {
  assert.equal(cookieEntry('totally_unknown'), null);
  assert.equal(cookieCategory('totally_unknown'), null);
  assert.equal(cookieCategory(''), null);
});

test('fallback cookies without a vendor keep their category', () => {
  assert.equal(cookieCategory('wp-settings-1'), 'necessary');
  assert.equal(cookieEntry('wordpress_logged_in_abc').provider, 'WordPress');
  assert.equal(cookieEntry('PHPSESSID').provider, 'PHP');
  assert.equal(cookieCategory('cookieconsent_status'), 'preferences');
});

test('cookiePatterns returns [] for an unknown vendor or one without cookies', () => {
  assert.deepEqual(cookiePatterns('nope'), []);
  assert.deepEqual(cookiePatterns('gtm'), []);
});

test('cookieKey is the §6.1 identity: name@domain+path, partition appended, never name-only', () => {
  assert.equal(cookieKey({ name: '_ga', domain: '.Shop.Example', path: '/' }), 'cookie:_ga@.shop.example/');
  assert.equal(cookieKey({ name: '_ga', domain: 'shop.example' }), 'cookie:_ga@shop.example/');
  assert.equal(cookieKey({ name: 'x', domain: 'cdn.example', path: '/a', partitionedTopLevelSite: 'https://shop.example' }),
    'cookie:x@cdn.example/a#partitioned:https://shop.example');
  assert.notEqual(cookieKey({ name: '_ga', domain: 'a.example' }), cookieKey({ name: '_ga', domain: 'b.example' }));
});
