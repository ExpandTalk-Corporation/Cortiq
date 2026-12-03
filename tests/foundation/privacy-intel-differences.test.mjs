// Spec 2026-12-02 §4.3 + AC3/AC4: comparison classes with no suggested winner; expected differences are catalogued rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIFFERENCE_RULES, compareFacts, inDraft, openItem } from '../../supabase/functions/_shared/privacy-intel/differences.ts';

const DAY = 86400;
const SUBJECT = 'cookie:_ga@.shop.example/';
const side = (sourceKind, value, context = {}, extra = {}) => ({ sourceKind, subjectKey: SUBJECT, attribute: 'lifetime', value, context, ...extra });
const chromium = { consent_state: 'accepted', environment: { browser: 'chromium', test_location: 'DE' } };

test('every rule has a source with URL and checked date', () => {
  assert.ok(DIFFERENCE_RULES.length >= 2);
  for (const r of DIFFERENCE_RULES) {
    assert.match(r.source.ref, /^https:\/\//, r.id);
    assert.match(r.source.checked, /^\d{4}-\d{2}-\d{2}$/, r.id);
  }
});

test('AC3: documented 730 d vs observed 400 d in Chromium is an expected difference, used in the draft with both values', () => {
  const c = compareFacts(side('documented', 730 * DAY), side('observed_test', 400 * DAY, chromium));
  assert.equal(c.class, 'expected_difference');
  assert.equal(c.ruleId, 'chrome.cookie_max_age_400d');
  assert.match(c.source.ref, /developer\.chrome\.com/);
  assert.deepEqual(c.values.map((v) => v.value), [730 * DAY, 400 * DAY]);
  assert.equal(inDraft(c), true);
  assert.equal(openItem(c), false);
});

test('AC3: CMP configured 365 d vs observed 30 d is a configuration mismatch, kept out of the draft', () => {
  const c = compareFacts(side('configured', 365 * DAY), side('observed_test', 30 * DAY, chromium));
  assert.equal(c.class, 'configuration_mismatch');
  assert.equal(inDraft(c), false);
  assert.equal(openItem(c), true);
});

test('AC3: declared GA4 retention 2 months vs configured 14 months is a conflict', () => {
  const s = (k, v) => ({ sourceKind: k, subjectKey: 'setting:ga4.retention', attribute: 'retention', value: v, context: {} });
  const c = compareFacts(s('customer_declared', 61 * DAY), s('configured', 426 * DAY));
  assert.equal(c.class, 'conflict');
  assert.equal(c.ruleId, null);
  assert.equal(openItem(c), true);
});

test('Safari caps script-set cookies at 7 days; an HTTP-set cookie gets no such excuse', () => {
  const webkit = { environment: { browser: 'webkit' } };
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 7 * DAY, webkit, { setBy: 'js' })).ruleId, 'safari.js_cookie_7d');
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 7 * DAY, webkit, { setBy: 'http' })).class, 'conflict');
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 400 * DAY, { environment: { browser: 'gecko' } })).class, 'conflict',
    'the Chrome cap does not explain another engine');
});

test('the cap only explains a documented value above it', () => {
  assert.equal(compareFacts(side('documented', 90 * DAY), side('observed_test', 400 * DAY, chromium)).class, 'conflict');
});

test('lifetimes within tolerance match; session matches session', () => {
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 730 * DAY - 3600, chromium)).class, 'match');
  assert.equal(compareFacts(side('documented', 900), side('observed_test', 930, chromium)).class, 'match');
  assert.equal(compareFacts(side('documented', 900), side('observed_test', 1200, chromium)).class, 'conflict');
  assert.equal(compareFacts(side('configured', 'session'), side('observed_test', 'session', chromium)).class, 'match');
  assert.equal(compareFacts(side('configured', 'session'), side('observed_test', 400 * DAY, chromium)).class, 'configuration_mismatch');
});

test('Review Focus 3 / AC4: the same cookie in another consent state, market or browser is not comparable, never a conflict', () => {
  const accepted = side('observed_test', 400 * DAY, { consent_state: 'accepted', environment: { browser: 'chromium' } });
  const rejected = side('observed_test', 30 * DAY, { consent_state: 'rejected', environment: { browser: 'chromium' } });
  assert.deepEqual([compareFacts(accepted, rejected).class, compareFacts(accepted, rejected).reason], ['not_comparable', 'different_context']);
  const eu = side('observed_test', 400 * DAY, { market: 'eu' });
  const us = side('observed_test', 30 * DAY, { market: 'us_other' });
  assert.equal(compareFacts(eu, us).class, 'not_comparable');
  const webkit = side('observed_test', 7 * DAY, { environment: { browser: 'webkit' } });
  assert.equal(compareFacts(accepted, webkit).class, 'not_comparable');
  assert.equal(inDraft(compareFacts(eu, us)), false);
  assert.equal(openItem(compareFacts(eu, us)), false);
});

test('a context field set on one side only is comparable (documented values have no context)', () => {
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 730 * DAY, chromium)).class, 'match');
});

test('different subject or attribute is not comparable', () => {
  assert.equal(compareFacts(side('documented', 1), { ...side('documented', 1), subjectKey: 'cookie:_gid@.shop.example/' }).class, 'not_comparable');
  assert.equal(compareFacts(side('documented', 1), { ...side('documented', 1), attribute: 'presence' }).class, 'not_comparable');
});

test('lists compare as sets', () => {
  const p = (k, v) => ({ sourceKind: k, subjectKey: 'vendor:ga4', attribute: 'purposes', value: v, context: {} });
  assert.equal(compareFacts(p('configured', ['statistics', 'ad_measurement']), p('customer_declared', ['ad_measurement', 'statistics'])).class, 'match');
  assert.equal(compareFacts(p('configured', ['statistics']), p('customer_declared', ['ad_measurement'])).class, 'conflict');
});

test('final review: the lifetime tolerance is relative — one day vs two days is not a match', () => {
  assert.equal(compareFacts(side('documented', DAY), side('observed_test', 2 * DAY, chromium)).class, 'conflict');
  assert.equal(compareFacts(side('documented', 20 * 3600), side('observed_test', 44 * 3600, chromium)).class, 'conflict');
  assert.equal(compareFacts(side('configured', 0), side('observed_test', DAY, chromium)).class, 'configuration_mismatch');
  assert.equal(compareFacts(side('documented', 90 * DAY), side('observed_test', 90 * DAY - 3600, chromium)).class, 'match', 'clock skew still matches');
});

test('minor 1: two observed facts with a context field on one side only are not comparable (unknown context ≠ conflict)', () => {
  const rejected = side('observed_test', 30 * DAY, { consent_state: 'rejected' });
  const unknown = side('observed_traffic', 400 * DAY, {});
  const c = compareFacts(rejected, unknown);
  assert.deepEqual([c.class, c.reason], ['not_comparable', 'different_context']);
  assert.equal(compareFacts(side('observed_test', 30 * DAY, { environment: { browser: 'webkit' } }), side('observed_test', 400 * DAY)).class, 'not_comparable');
  assert.equal(compareFacts(side('observed_test', 400 * DAY, { market: 'eu' }), side('observed_test', 400 * DAY)).class, 'match', 'equal values still match');
});

test('minor 2: browser names compare case-insensitively and by engine', () => {
  const upper = side('observed_test', 400 * DAY, { environment: { browser: 'Chromium' } });
  const chrome = side('observed_test', 400 * DAY, { environment: { browser: 'chrome' } });
  assert.equal(compareFacts(upper, chrome).class, 'match');
  assert.equal(compareFacts(side('documented', 730 * DAY), upper).ruleId, 'chrome.cookie_max_age_400d');
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 7 * DAY, { environment: { browser: 'Safari' } }, { setBy: 'js' })).ruleId, 'safari.js_cookie_7d');
  assert.equal(compareFacts(chrome, side('observed_test', 30 * DAY, { environment: { browser: 'Firefox' } })).class, 'not_comparable');
});
