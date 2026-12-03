import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOGLE_SIGNALS, GOOGLE_CONSENT_MODE, googleSignalsFor, isEnhancedConversions, TERMS_OWNERS, termsOwnerFor } from '../../supabase/functions/_shared/vendor-signals.ts';
import { PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { METHODS } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
import { vendorById } from '../../supabase/functions/_shared/tracking-vendors.ts';

test('Consent Mode map: four signals, known purposes and methods only', () => {
  assert.deepEqual([...GOOGLE_SIGNALS], ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage']);
  assert.deepEqual(GOOGLE_CONSENT_MODE.map((m) => m.signal).sort(), [...GOOGLE_SIGNALS].sort());
  for (const m of GOOGLE_CONSENT_MODE) {
    if (m.purposes !== 'all') for (const p of m.purposes) assert.ok(PURPOSES.includes(p), `${m.signal}: ${p}`);
    if (m.methods !== 'all') for (const x of m.methods) assert.ok(METHODS.includes(x), `${m.signal}: ${x}`);
    assert.ok(m.meaning.length > 10);
  }
});

test('googleSignalsFor: many-to-many per spec §7.3', () => {
  assert.deepEqual(googleSignalsFor('ad_measurement', 'hashed_contact'), ['ad_user_data']);
  assert.deepEqual(googleSignalsFor('ad_personalization', 'cookie_or_storage'), ['ad_storage', 'ad_personalization']);
  assert.deepEqual(googleSignalsFor('statistics', 'cookie_or_storage'), ['analytics_storage']);
  assert.deepEqual(googleSignalsFor('agent_measurement', 'ip_address'), []);
});

test('AC9: ad_user_data granted without hashed contact is not Enhanced Conversions; EC only from hashed_contact evidence', () => {
  assert.equal(isEnhancedConversions({ signals: { ad_user_data: 'granted' }, methods: ['click_id', 'server_upload'] }), false);
  assert.equal(isEnhancedConversions({ signals: { ad_user_data: 'granted' }, methods: [] }), false);
  assert.equal(isEnhancedConversions({ methods: ['hashed_contact'] }), true);
  assert.equal(isEnhancedConversions({ signals: { ad_user_data: 'denied' }, methods: ['hashed_contact'] }), true,
    'the observation is reported as EC; whether it was allowed is a separate finding');
});

test('terms owners: registry ids exist; unknown vendors have no owner', () => {
  for (const id of Object.keys(TERMS_OWNERS)) assert.ok(vendorById(id), `${id} missing from tracking-vendors.ts`);
  assert.equal(termsOwnerFor('google-ads'), 'google');
  assert.equal(termsOwnerFor('ga4'), 'google');
  assert.equal(termsOwnerFor('meta'), null);
  assert.equal(termsOwnerFor(''), null);
});
