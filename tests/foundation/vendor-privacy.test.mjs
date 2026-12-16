// Spec 2026-12-02 §6.4 + §5.5: vendor privacy fields (null = unknown) and IP processing per purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRACKING_VENDORS, vendorPrivacy, ipProcessingPurposes, UNKNOWN_PRIVACY } from '../../supabase/functions/_shared/tracking-vendors.ts';
import { VENDOR_TERMS_PACK } from '../../supabase/functions/_shared/jurisdiction/vendor-terms.ts';

const ruleIds = new Set(VENDOR_TERMS_PACK.rules.map((r) => r.id));
const DAY = /^\d{4}-\d{2}-\d{2}$/;

test('every termsRef resolves to a vendor-terms rule and every IP entry is sourced', () => {
  for (const v of TRACKING_VENDORS) {
    if (!v.privacy) continue;
    for (const ref of v.privacy.termsRefs) assert.ok(ruleIds.has(ref), `${v.id}: ${ref}`);
    for (const ip of v.privacy.ipProcessing) {
      assert.ok(ip.purposes.length > 0, v.id);
      assert.match(ip.from, DAY);
      assert.match(ip.source.ref, /^https:\/\//);
      assert.match(ip.source.checked, DAY);
      if (ip.termsRef) assert.ok(ruleIds.has(ip.termsRef), `${v.id}: ${ip.termsRef}`);
    }
  }
});

test('Google IP processing cites the same source as the google.ip_based_ads rule', () => {
  const rule = VENDOR_TERMS_PACK.rules.find((r) => r.id === 'google.ip_based_ads');
  for (const id of ['ga4', 'google-ads']) {
    const [ip] = vendorPrivacy(id).ipProcessing;
    assert.ok(rule.sources.some((s) => s.ref === ip.source.ref), id);
    assert.equal(ip.from, rule.effectiveFrom);
    assert.deepEqual([...ip.markets], [...rule.markets]);
  }
  assert.deepEqual([...vendorPrivacy('google-ads').termsRefs].sort(),
    ['google.consent_signals', 'google.ec_terms', 'google.eucp.measurement', 'google.eucp.personalization', 'google.ip_based_ads']);
});

test('IP purposes start on the effective date and only in the listed markets', () => {
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-08-02', 'eu'), []);
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-08-03', 'eu'), ['ad_measurement', 'ad_personalization']);
  assert.deepEqual(ipProcessingPurposes('ga4', '2026-12-03', 'ch', ['google_ads_link']), ['ad_measurement', 'ad_personalization']);
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-12-03', 'us_other'), []);
  assert.deepEqual(ipProcessingPurposes('meta', '2026-12-03', 'eu'), [], 'no documented IP processing = none listed');
  assert.deepEqual(ipProcessingPurposes('nope', '2026-12-03', 'eu'), []);
});

test('unverified facts stay null: unknown is shown as unknown', () => {
  const g = vendorPrivacy('google-ads');
  assert.equal(g.legalEntity, null);
  assert.equal(g.transfer, null);
  assert.equal(g.privacyUrl, 'https://policies.google.com/privacy');
  assert.deepEqual(vendorPrivacy('hotjar'), UNKNOWN_PRIVACY);
  assert.equal(vendorPrivacy('nope'), null);
  assert.equal(UNKNOWN_PRIVACY.processingCountries, null);
});

test('minor 4: GA4 IP addresses serve ad purposes only when GA4 is linked to Google Ads', () => {
  const [ga4] = vendorPrivacy('ga4').ipProcessing;
  assert.equal(ga4.condition, 'google_ads_link');
  assert.deepEqual(ipProcessingPurposes('ga4', '2026-12-03', 'eu'), [], 'no known Ads link = no ad purposes');
  assert.deepEqual(ipProcessingPurposes('ga4', '2026-12-03', 'eu', ['google_ads_link']), ['ad_measurement', 'ad_personalization']);
  const [ads] = vendorPrivacy('google-ads').ipProcessing;
  assert.equal(ads.condition, null, 'Google Ads itself needs no link');
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-12-03', 'eu'), ['ad_measurement', 'ad_personalization']);
});

test('every recipientRole and pageParams value is sourced and dated (spec 2026-12-12 §2.2, §4.2)', () => {
  for (const v of TRACKING_VENDORS) {
    const p = v.privacy;
    if (!p) continue;
    if (p.recipientRole) {
      assert.ok(['own_purposes', 'processor'].includes(p.recipientRole.value), v.id);
      assert.match(p.recipientRole.source.ref, /^https:\/\//, v.id);
      assert.match(p.recipientRole.source.checked, DAY, v.id);
    }
    if (p.pageParams) {
      assert.ok(p.pageParams.names.length > 0, v.id);
      assert.ok(['vendor_docs', 'tag_script'].includes(p.pageParams.basis), v.id);
      assert.match(p.pageParams.source.ref, /^https:\/\//, v.id);
      assert.match(p.pageParams.source.checked, DAY, v.id);
    }
  }
});

test('unknown privacy has no role and no page parameters', () => {
  assert.equal(UNKNOWN_PRIVACY.recipientRole, null);
  assert.equal(UNKNOWN_PRIVACY.pageParams, null);
  assert.equal(vendorPrivacy('hotjar').recipientRole, null);
});

test('verified roles and page parameters', () => {
  assert.equal(vendorPrivacy('meta').recipientRole.value, 'own_purposes');
  assert.equal(vendorPrivacy('cortiq').recipientRole.value, 'processor');
  assert.equal(vendorPrivacy('google-ads').recipientRole, null);
  assert.equal(vendorPrivacy('ga4').recipientRole, null);
  assert.deepEqual([...vendorPrivacy('meta').pageParams.names], ['dl', 'rl']);
  assert.deepEqual([...vendorPrivacy('ga4').pageParams.names], ['dl', 'dt']);
  assert.equal(vendorPrivacy('ga4').ipProcessing[0].condition, 'google_ads_link');
});
