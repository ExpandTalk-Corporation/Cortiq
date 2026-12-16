// ga4-import/daily.ts: GA4 rows → masked daily rows; paging stops at 5 pages and reports truncation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeThrough, dailyRows, fetchAllPages, ga4Day, maskedPath, MAX_PAGES, PAGE_SIZE } from '../../supabase/functions/ga4-import/daily.ts';

const RANGE = { startDate: '2026-10-01', endDate: '2026-10-07' };
const gaRow = (date, path, event, sm, device, eventCount, conversions) => ({
  dimensionValues: [date, path, event, sm, device].map((value) => ({ value })),
  metricValues: [eventCount, conversions].map((value) => ({ value: String(value) })),
});

test('ga4Day parses YYYYMMDD and rejects anything else', () => {
  assert.equal(ga4Day('20261001'), '2026-10-01');
  assert.equal(ga4Day('2026-10-01'), null);
  assert.equal(ga4Day('(other)'), null);
});

test('maskedPath drops the query string and masks IDs', () => {
  assert.equal(maskedPath('/thanks?email=a@b.se'), '/thanks');
  assert.equal(maskedPath('/order/123456/receipt'), '/order/:id/receipt');
  assert.equal(maskedPath(''), '/');
});

test('one row per GA4 day; masked duplicates are summed', () => {
  const rows = dailyRows([
    gaRow('20261001', '/order/123456', 'purchase', 'google / cpc', 'mobile', 2, 1),
    gaRow('20261001', '/order/234567', 'purchase', 'google / cpc', 'mobile', 3, 2),
    gaRow('20261002', '/contact', 'generate_lead', 'direct / (none)', 'desktop', 1, 1),
  ], RANGE);
  assert.deepEqual(rows, [
    { day: '2026-10-01', event_name: 'purchase', source_medium: 'google / cpc', device: 'mobile', page_path: '/order/:id', conversions: 3, event_count: 5 },
    { day: '2026-10-02', event_name: 'generate_lead', source_medium: 'direct / (none)', device: 'desktop', page_path: '/contact', conversions: 1, event_count: 1 },
  ]);
});

test('rows without conversions, outside the range or without an event name are skipped', () => {
  const rows = dailyRows([
    gaRow('20261001', '/', 'page_view', 'x', 'desktop', 50, 0),
    gaRow('20260930', '/', 'purchase', 'x', 'desktop', 1, 1),
    gaRow('20261001', '/', '(not set)', 'x', 'desktop', 1, 1),
    gaRow('bad', '/', 'purchase', 'x', 'desktop', 1, 1),
  ], RANGE);
  assert.deepEqual(rows, []);
});

test('identifying source/medium is blanked, identifying event names are skipped', () => {
  const rows = dailyRows([
    gaRow('20261001', '/', 'purchase', 'jane@example.com / email', 'desktop', 1, 1),
    gaRow('20261001', '/', 'lead_jane@example.com', 'x', 'desktop', 1, 1),
  ], RANGE);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_medium, '');
});

test('fetchAllPages pages by offset until GA4 has no more rows', async () => {
  const offsets = [];
  const res = await fetchAllPages(async (offset) => {
    offsets.push(offset);
    const left = 15_000 - offset;
    return { rowCount: 15_000, rows: Array.from({ length: Math.min(PAGE_SIZE, left) }, () => ({})) };
  });
  assert.deepEqual(offsets, [0, PAGE_SIZE]);
  assert.equal(res.rows.length, 15_000);
  assert.equal(res.truncated, false);
});

test('fetchAllPages stops after MAX_PAGES and reports truncation', async () => {
  let calls = 0;
  const res = await fetchAllPages(async () => { calls++; return { rowCount: 999_999, rows: Array.from({ length: PAGE_SIZE }, () => ({})) }; });
  assert.equal(calls, MAX_PAGES);
  assert.equal(res.truncated, true);
});

test('fetchAllPages handles an empty report', async () => {
  assert.deepEqual(await fetchAllPages(async () => ({})), { rows: [], truncated: false });
});

test('a GA4 row repeated across pages is counted once', () => {
  const dup = gaRow('20261001', '/contact', 'generate_lead', 'x', 'desktop', 4, 2);
  const rows = dailyRows([dup, gaRow('20261001', '/contact', 'generate_lead', 'x', 'mobile', 1, 1), dup], RANGE);
  assert.deepEqual(rows.map((r) => [r.device, r.conversions, r.event_count]), [['desktop', 2, 4], ['mobile', 1, 1]]);
});

test('completeThrough is null for a full report and the day before the last read day when truncated', () => {
  const rows = [gaRow('20261002', '/', 'a', '', '', 1, 1), gaRow('20261004', '/', 'a', '', '', 1, 1)];
  assert.equal(completeThrough(rows, false), null);
  assert.equal(completeThrough(rows, true), '2026-10-03');
  assert.equal(completeThrough([gaRow('20261101', '/', 'a', '', '', 1, 1)], true), '2026-10-31');
  assert.equal(completeThrough([], true), null);
});
