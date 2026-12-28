// tests/foundation/customer-value.test.mjs
// Customer value tab (`user-ltv`): conversions from conversion_events for the global date range ×
// a manual average customer value (20261231200026_customer_value.sql). Replaces the dead
// user-lifetime-value path (user_identities has no writer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import {
  parseCustomerValue, estimateValue, valuePerGoal, parseAmountInput, formatMoney,
} from '../../src/lib/customerValue.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const src = (p) => read(`../../${p}`);

test('PostgreSQL: get_customer_value counts conversions in range, owner only; setting constraint', async () => {
  const db = new PGlite();
  const sql = read('./customer-value.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
});

test('estimate: own value wins, average fills the rest, null without an average', () => {
  assert.equal(estimateValue({ conversions: 4, valuedConversions: 1, ownValueSum: 250 }, 5000), 250 + 3 * 5000);
  assert.equal(estimateValue({ conversions: 4, valuedConversions: 1, ownValueSum: 250 }, null), null);
  assert.equal(estimateValue({ conversions: 2, valuedConversions: 2, ownValueSum: 90 }, null), 90, 'all valued');
  assert.equal(estimateValue({ conversions: 0, valuedConversions: 0, ownValueSum: 0 }, null), 0);
});

test('per goal: first matching goal wins, unmatched events listed after goals', () => {
  const data = parseCustomerValue({
    conversions: 6, converting_sessions: 5, without_session: 0, valued_conversions: 1, own_value_sum: '250',
    events: [
      { event_name: 'Contact form', element_selector: null, conversions: 3, valued_conversions: 0, own_value_sum: 0 },
      { event_name: 'Booking', element_selector: null, conversions: 1, valued_conversions: 1, own_value_sum: 250 },
      { event_name: 'legacy click', element_selector: '#buy-now', conversions: 1, valued_conversions: 0, own_value_sum: 0 },
      { event_name: 'Old goal', element_selector: null, conversions: 1, valued_conversions: 0, own_value_sum: 0 },
    ],
  });
  assert.equal(data.own_value_sum, 250, 'numeric strings parsed');
  const goals = [
    { id: 'g1', name: 'Booking', selector: '#buy-now' },
    { id: 'g2', name: 'Contact form', selector: 'form' },
    { id: 'g3', name: 'Newsletter', selector: '' },
  ];
  const rows = valuePerGoal(data, goals, 100);
  assert.deepEqual(rows.map((r) => [r.label, r.isGoal, r.conversions, r.estimatedValue]), [
    ['Contact form', true, 3, 300],
    ['Booking', true, 2, 350],
    ['Newsletter', true, 0, 0],
    ['Old goal', false, 1, 100],
  ]);
  assert.equal(rows.reduce((s, r) => s + r.conversions, 0), 6, 'no conversion counted twice');
  assert.equal(valuePerGoal(data, goals, null)[0].estimatedValue, null);
});

test('parseCustomerValue tolerates null and junk', () => {
  const d = parseCustomerValue(null);
  assert.equal(d.conversions, 0);
  assert.deepEqual(d.events, []);
});

test('amount input: empty clears, comma decimal, rejects junk', () => {
  assert.equal(parseAmountInput(''), null);
  assert.equal(parseAmountInput(' 5 000,50 '), 5000.5);
  assert.equal(parseAmountInput('12.345'), undefined);
  assert.equal(parseAmountInput('-1'), undefined);
  assert.equal(parseAmountInput('abc'), undefined);
  assert.equal(parseAmountInput('1000000000'), undefined);
  assert.match(formatMoney(15250, 'SEK'), /15,250/);
});

test('the tab reads conversion_events via the hook, follows the date range and no longer calls user-lifetime-value', () => {
  const tab = src('src/components/dashboard/tabs/UserLTVTab.tsx');
  assert.doesNotMatch(tab, /functions\.invoke/);
  assert.doesNotMatch(tab, /DateRangePicker/, 'no local date control');
  assert.match(tab, /useCustomerValue\(siteId\)/);
  assert.match(tab, /Estimate/);
  assert.match(tab, /onNavigate\('conversion-goals'\)/, 'empty state points to Conversion Goals');
  const hook = src('src/hooks/useCustomerValue.ts');
  assert.match(hook, /useDashboardFilters\(\)/);
  assert.match(hook, /queryKey: \['customer-value', siteId, p_from, p_to\]/);
  assert.match(hook, /rpc\('get_customer_value', \{ p_site_id: siteId, p_from, p_to \}\)/);
  const tabs = src('src/components/dashboard/DashboardTabs.tsx');
  const set = tabs.match(/const DATE_AWARE = new Set\(\[([\s\S]*?)\]\);/)[1];
  assert.match(set, /'user-ltv'/);
  // The only mention left in the tab is the comment explaining the retirement.
  assert.doesNotMatch(tab.replace(/^\/\/.*$/gm, ''), /user-lifetime-value/);
});
