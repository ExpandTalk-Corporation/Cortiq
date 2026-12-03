import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VENDOR_TERMS_PACK, VENDOR_TERMS_VERSION, RECOMMENDATIONS } from '../../supabase/functions/_shared/jurisdiction/vendor-terms.ts';
import { decideLayers } from '../../supabase/functions/_shared/jurisdiction/layers.ts';
import { MARKETS, PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { METHODS } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
import { PACK } from '../../supabase/functions/_shared/jurisdiction/packs.ts';

const BANNED = [/no consent needed/i, /gdpr[- ]compliant without consent/i, /no banner needed/i, /\bcompliant\b/i];
const ip = (country, region = null) => ({ country, region, geoSource: 'ip' });
const input = (over) => ({
  visitor: ip('DE'), customer: { establishment: 'SE', markets: ['eu'], appliesLaws: {} }, purpose: 'ad_measurement',
  signals: { consent: { analytics: null, marketing: null }, evidence: 'none', gpc: false },
  technique: { storage: 'none', identifiers: 'none' }, exceptions: [], vendors: ['google-ads'], testSite: true,
  now: new Date('2026-12-03T12:00:00Z'), ...over,
});
const ids = (d) => d.vendorTerms.map((h) => `${h.ruleId}:${h.market}`).sort();

test('pack snapshot: five Google draft rules, version, invariants', () => {
  assert.equal(VENDOR_TERMS_PACK.version, VENDOR_TERMS_VERSION);
  assert.deepEqual(VENDOR_TERMS_PACK.rules.map((r) => [`${r.id}@${r.version}`, r.status]), [
    ['google.eucp.personalization@1', 'draft'], ['google.eucp.measurement@1', 'draft'], ['google.consent_signals@1', 'draft'],
    ['google.ip_based_ads@1', 'draft'], ['google.ec_terms@1', 'draft'],
  ]);
  for (const r of VENDOR_TERMS_PACK.rules) {
    assert.equal(r.kind, 'vendor_terms', r.id);
    assert.equal(r.vendor, 'google', r.id);
    assert.equal(r.relaxable, false, `${r.id}: customers cannot relax vendor terms`);
    assert.equal(r.approval, null, r.id);
    assert.ok(r.markets.every((m) => MARKETS.includes(m)) && r.purposes.every((p) => PURPOSES.includes(p)), r.id);
    assert.ok(!r.methods || r.methods.every((m) => METHODS.includes(m)), r.id);
    assert.ok(r.sources.length && r.sources.every((s) => s.title && s.ref && /^\d{4}-\d{2}-\d{2}$/.test(s.checked)), r.id);
    assert.ok(r.uncertainties.length > 0, r.id);
    assert.match(r.assessment, /^Hypothesis/, r.id);
    for (const re of BANNED) assert.doesNotMatch(JSON.stringify(r), re, r.id);
  }
  for (const re of BANNED) assert.doesNotMatch(JSON.stringify(RECOMMENDATIONS), re);
  assert.ok(PACK.rules.every((r) => (r.kind ?? 'law') === 'law'), 'law pack holds no vendor terms');
});

test('AC8: EU shows Google consent-signal requirement; UK and CH get a CortIQ recommendation instead', () => {
  const eu = decideLayers(input({}));
  const sig = eu.vendorTerms.find((h) => h.ruleId === 'google.consent_signals@1');
  assert.ok(sig && sig.market === 'eu' && sig.requirements.some((q) => q.id === 'google.verified_consent_signals'));
  assert.equal(eu.recommendations.length, 0);
  for (const [country, market] of [['GB', 'uk'], ['CH', 'ch']]) {
    const d = decideLayers(input({ visitor: ip(country), customer: { establishment: 'SE', markets: [market], appliesLaws: {} } }));
    assert.ok(!d.vendorTerms.some((h) => h.ruleId === 'google.consent_signals@1'), market);
    assert.deepEqual(d.recommendations.map((r) => [r.id, r.market, r.label]), [['cortiq.google.consent_signals', market, 'CortIQ recommendation']]);
  }
});

test('AC8: google.ip_based_ads appears for eu/uk/ch with lawyer question L7, under both ad purposes', () => {
  for (const [country, market] of [['DE', 'eu'], ['GB', 'uk'], ['CH', 'ch']]) {
    for (const purpose of ['ad_measurement', 'ad_personalization']) {
      const d = decideLayers(input({ visitor: ip(country), customer: { establishment: 'SE', markets: [market], appliesLaws: {} }, purpose, method: 'ip_address' }));
      const h = d.vendorTerms.find((x) => x.ruleId === 'google.ip_based_ads@1');
      assert.ok(h, `${market} ${purpose}`);
      assert.deepEqual(h.lawyerQuestions, ['L7']);
    }
  }
  const us = decideLayers(input({ visitor: ip('US', 'TX'), customer: { establishment: 'US', markets: ['us_other'], appliesLaws: {} }, method: 'ip_address' }));
  assert.ok(!us.vendorTerms.some((x) => x.ruleId === 'google.ip_based_ads@1'));
});

test('Review focus 2: ip_based_ads is not shown before 2026-08-01', () => {
  const d = decideLayers(input({ method: 'ip_address', now: new Date('2026-07-31T23:59:59Z') }));
  assert.ok(!d.vendorTerms.some((x) => x.ruleId === 'google.ip_based_ads@1'));
});

test('ec_terms: all markets, only hashed_contact under ad_measurement; unknown method shows a scoped rule only when it tightens (AC9)', () => {
  const ec = (over) => decideLayers(input({ visitor: ip('JP'), customer: { establishment: 'JP', markets: ['other'], appliesLaws: {} }, ...over }));
  assert.ok(ec({ method: 'hashed_contact' }).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'));
  assert.ok(!ec({ method: 'click_id' }).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'));
  assert.ok(!ec({}).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'), 'unknown method: no EC requirements without hashed_contact evidence');
  const tight = { version: 't', rules: [{ ...VENDOR_TERMS_PACK.rules.find((r) => r.id === 'google.ec_terms'), outcome: 'blocked', status: 'approved_internal' }] };
  assert.ok(decideLayers(input({ visitor: ip('JP'), customer: { establishment: 'JP', markets: ['other'], appliesLaws: {} } }), tight).vendorTerms.length, 'unknown method: a stricter scoped rule still shows');
  assert.ok(!ec({ purpose: 'ad_personalization', method: 'hashed_contact' }).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'));
});

test('strictest wins: personalization rule decides when stricter than the law layer; drafts only count on test sites', () => {
  const lawLoose = { version: 't', rules: [{ ...PACK.rules[0], id: 'test.loose', markets: ['eu'], purposes: ['ad_personalization'], outcome: 'allowed', status: 'draft' }] };
  const d = decideLayers(input({ purpose: 'ad_personalization', pack: lawLoose }));
  assert.equal(d.law.outcome, 'allowed');
  assert.equal(d.result, 'needs_opt_in');
  assert.equal(d.decidingLayer, 'vendor_terms');
  const prod = decideLayers(input({ purpose: 'ad_personalization', pack: lawLoose, testSite: false }));
  assert.ok(prod.vendorTerms.every((h) => h.applies === false), 'draft vendor rules are listed but do not apply on customer sites');
  assert.equal(prod.decidingLayer, 'law');
});

test('no relax: exceptions never touch vendor terms; tighten Off still wins through the law layer', () => {
  const exc = [{ ruleId: 'google.eucp.personalization@1', jurisdiction: 'eu', purpose: 'ad_personalization', legalBasis: 'x', assessmentRef: 'x',
    approvedBy: 'x', approvedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-06-01T00:00:00Z' }];
  const d = decideLayers(input({ purpose: 'ad_personalization', exceptions: exc }));
  assert.ok(d.vendorTerms.some((h) => h.ruleId === 'google.eucp.personalization@1' && h.applies && h.outcome === 'needs_opt_in'));
  assert.equal(d.result, 'needs_opt_in');
  const off = decideLayers(input({ tighten: { ad_measurement: 'off' } }));
  assert.equal(off.result, 'blocked');
  assert.equal(off.decidingLayer, 'law');
});

test('Review focus 3: unknown geo, no profile → fallback markets still show the EU requirement', () => {
  const d = decideLayers(input({ visitor: { country: null, region: null, geoSource: 'unknown' }, customer: null }));
  assert.deepEqual(d.law.markets.sort(), ['ca_qc', 'eu', 'uk']);
  assert.ok(d.vendorTerms.some((h) => h.ruleId === 'google.consent_signals@1' && h.market === 'eu'));
  assert.ok(d.recommendations.some((r) => r.market === 'uk'));
});

test('Review focus 5: non-Google or empty vendor list → law layer only', () => {
  for (const vendors of [['meta'], [], undefined]) {
    const d = decideLayers(input({ vendors }));
    assert.deepEqual(d.vendorTerms, []);
    assert.deepEqual(d.recommendations, []);
    assert.equal(d.decidingLayer, 'law');
    assert.equal(d.result, d.law.outcome);
  }
});
