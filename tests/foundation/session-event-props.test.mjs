// tests/foundation/session-event-props.test.mjs
// props written to session_events: flat, safe keys, ≤ 1 kB, identifying values masked, click IDs,
// email and transaction IDs never pass (spec docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanProps, eventNameFrom, pagePathFrom, BLOCKED_KEYS, ECOMMERCE_KEYS } from '../../supabase/functions/_shared/session-event-props.js';

test('empty input gives an empty object', () => {
  assert.deepEqual(cleanProps(undefined), {});
  assert.deepEqual(cleanProps(null), {});
});

test('non-objects, arrays and nested values reject the whole props', () => {
  assert.equal(cleanProps('plan=pro'), null);
  assert.equal(cleanProps([1, 2]), null);
  assert.equal(cleanProps({ plan: 'pro', meta: { a: 1 } }), null);
  assert.equal(cleanProps({ plan: 'pro', tags: ['a'] }), null);
});

test('bad keys are dropped, good keys kept', () => {
  assert.deepEqual(cleanProps({ plan: 'pro', 'Plan': 'x', 'a-b': 1, ['k'.repeat(41)]: 1, step_2: true }), { plan: 'pro', step_2: true });
});

test('blocked keys never pass, not even when allowed', () => {
  const raw = Object.fromEntries(BLOCKED_KEYS.map((k) => [k, 'abc']));
  assert.deepEqual(cleanProps({ ...raw, plan: 'pro' }), { plan: 'pro' });
  assert.deepEqual(cleanProps({ ...raw }, [...BLOCKED_KEYS]), {});
  for (const k of ['gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id', 'wbraid', 'gbraid', 'email', 'phone',
                   'transaction_id', 'order_id', 'user_id', 'visitor_id', 'ip']) {
    assert.ok(BLOCKED_KEYS.includes(k), `${k} blocked`);
  }
});

test('values: strings trimmed and capped, numbers finite, booleans kept, others dropped', () => {
  assert.deepEqual(cleanProps({ a: '  x  ', b: 'y'.repeat(150), c: 3.5, d: Infinity, e: false, f: undefined, g: null }),
    { a: 'x', b: 'y'.repeat(100), c: 3.5, e: false });
});

test('identifying values are masked', () => {
  assert.deepEqual(cleanProps({ who: 'jane@example.com', ref: '1234567', token: 'eyJhbGciOi.eyJzdWIi' }),
    { who: ':id', ref: ':id', token: ':id' });
});

test('item_id and form_id keep product numbers and GUIDs, mask only emails', () => {
  assert.deepEqual(cleanProps({ form_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' }), { form_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' });
  assert.deepEqual(cleanProps({ item_id: '10023456' }, ECOMMERCE_KEYS), { item_id: '10023456' });
  assert.deepEqual(cleanProps({ item_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' }, ECOMMERCE_KEYS),
    { item_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' });
  assert.deepEqual(cleanProps({ item_id: 'jane@example.com' }, ECOMMERCE_KEYS), { item_id: ':id' });
});

test('allow list limits the keys', () => {
  assert.deepEqual(
    cleanProps({ item_id: 'sku1', item_name: 'Boot', price: 99, quantity: 2, currency: 'SEK', value: 198, coupon: 'X', transaction_id: 't1' }, ECOMMERCE_KEYS),
    { item_id: 'sku1', item_name: 'Boot', price: 99, quantity: 2, currency: 'SEK', value: 198 });
});

test('more than 1 kB after cleaning rejects the props', () => {
  const big = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, 'v'.repeat(100)]));
  assert.equal(cleanProps(big), null);
  const ok = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, 'v'.repeat(100)]));
  assert.equal(Object.keys(cleanProps(ok)).length, 5);
});

test('eventNameFrom normalises or rejects', () => {
  assert.equal(eventNameFrom('Add To Cart'), 'add_to_cart');
  assert.equal(eventNameFrom('page_view'), 'page_view');
  assert.equal(eventNameFrom('x'.repeat(60)), 'x'.repeat(40));
  assert.equal(eventNameFrom('!!!'), null);
  assert.equal(eventNameFrom(5), null);
});

test('pagePathFrom drops query and masks identifying segments', () => {
  assert.equal(pagePathFrom('https://shop.example/checkout/?email=a@b.se#x'), '/checkout');
  assert.equal(pagePathFrom('/order/1234567/receipt'), '/order/:id/receipt');
  assert.equal(pagePathFrom(''), null);
  assert.equal(pagePathFrom(42), null);
});

test('numeric values are masked when they look identifying, except amount keys', () => {
  assert.deepEqual(cleanProps({ ref_num: 701234567, n: 3 }), { ref_num: ':id', n: 3 });
  assert.deepEqual(
    cleanProps({ price: 12990000, quantity: 2, value: 25980000, item_id: 10023456 }, ECOMMERCE_KEYS),
    { price: 12990000, quantity: 2, value: 25980000, item_id: 10023456 });
});
