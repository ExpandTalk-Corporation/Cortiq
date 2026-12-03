// Spec 2026-12-02 §4.1, §4.2, §4.6: source kinds, subject kinds and the attribute catalogue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATTRIBUTES, SOURCE_KINDS, SUBJECT_KINDS, attribute, isAttribute, allowsSource, allowsSubject, validateFactValue, contextKey } from '../../supabase/functions/_shared/privacy-intel/attributes.ts';

test('the five source kinds and ten subject kinds of the spec', () => {
  assert.deepEqual([...SOURCE_KINDS], ['observed_test', 'observed_traffic', 'configured', 'customer_declared', 'legal_assessment']);
  assert.deepEqual([...SUBJECT_KINDS], ['cookie', 'storage_key', 'vendor', 'tag', 'request', 'consent_signal', 'setting', 'transfer', 'contract', 'market_traffic']);
});

test('catalogue entries are unique and well-formed', () => {
  const ids = new Set();
  for (const a of ATTRIBUTES) {
    assert.ok(!ids.has(a.id), a.id); ids.add(a.id);
    assert.match(a.id, /^[a-z_]+$/);
    assert.ok(a.subjects.length && a.subjects.every((s) => SUBJECT_KINDS.includes(s)), a.id);
    assert.ok(a.sourceKinds.length && a.sourceKinds.every((s) => SOURCE_KINDS.includes(s)), a.id);
    if (a.valueType === 'enum' || a.valueType === 'enum_list') assert.ok(a.values?.length, a.id);
    assert.ok(a.description.length > 10, a.id);
  }
  for (const id of ['lifetime', 'presence', 'category', 'purposes', 'vendor', 'partitioned', 'third_party', 'set_by', 'renewed_on_activity', 'retention', 'consent_signal', 'enhanced_conversions', 'traffic_share', 'consent_answers', 'policy_hash', 'transfer_countries', 'contract_terms_accepted']) {
    assert.ok(isAttribute(id), id);
  }
  assert.equal(isAttribute('compliance_score'), false);
  assert.equal(attribute('nope'), null);
});

test('source and subject guards', () => {
  assert.equal(allowsSource('lifetime', 'observed_test'), true);
  assert.equal(allowsSource('lifetime', 'observed_traffic'), false);
  assert.equal(allowsSource('traffic_share', 'observed_traffic'), true);
  assert.equal(allowsSource('nope', 'configured'), false);
  assert.equal(allowsSubject('lifetime', 'cookie'), true);
  assert.equal(allowsSubject('lifetime', 'vendor'), false);
});

test('validateFactValue checks the value against its type', () => {
  assert.deepEqual(validateFactValue('lifetime', 34560000), []);
  assert.deepEqual(validateFactValue('lifetime', 'session'), []);
  assert.ok(validateFactValue('lifetime', -1).length);
  assert.ok(validateFactValue('lifetime', '2 years').length);
  assert.deepEqual(validateFactValue('presence', 'absent'), []);
  assert.ok(validateFactValue('presence', 'removed').length, 'never "removed" as a fact');
  assert.deepEqual(validateFactValue('purposes', ['statistics', 'ad_measurement']), []);
  assert.ok(validateFactValue('purposes', ['statistics', 'statistics']).length);
  assert.ok(validateFactValue('purposes', ['retargeting']).length);
  assert.deepEqual(validateFactValue('traffic_share', 0.41), []);
  assert.ok(validateFactValue('traffic_share', 41).length);
  assert.deepEqual(validateFactValue('consent_answers', 12), []);
  assert.ok(validateFactValue('consent_answers', 1.5).length);
  assert.deepEqual(validateFactValue('transfer_countries', ['US', 'IE']), []);
  assert.ok(validateFactValue('transfer_countries', ['usa']).length);
  assert.deepEqual(validateFactValue('policy_hash', 'a'.repeat(64)), []);
  assert.ok(validateFactValue('policy_hash', 'xyz').length);
  assert.deepEqual(validateFactValue('partitioned', false), []);
  assert.ok(validateFactValue('partitioned', 'false').length);
  assert.deepEqual(validateFactValue('vendor', 'ga4'), []);
  assert.ok(validateFactValue('vendor', '').length);
  assert.ok(validateFactValue('nope', 1).length);
});

test('contextKey is canonical: key order and undefined fields do not change identity', () => {
  const a = contextKey({ market: 'eu', consent_state: 'accepted', environment: { browser: 'chromium', test_location: 'DE' } });
  const b = contextKey({ environment: { test_location: 'DE', browser: 'chromium' }, consent_state: 'accepted', market: 'eu', period: undefined });
  assert.equal(a, b);
  assert.notEqual(a, contextKey({ market: 'uk', consent_state: 'accepted', environment: { browser: 'chromium', test_location: 'DE' } }));
  assert.equal(contextKey({}), '{}');
});

test('only attributes marked shareable may reach a share link', () => {
  assert.equal(attribute('policy_hash').shareable, false);
  assert.equal(attribute('contract_terms_accepted').shareable, false, 'declared contract details stay out of share links (AC14)');
  assert.equal(attribute('lifetime').shareable, true);
});
