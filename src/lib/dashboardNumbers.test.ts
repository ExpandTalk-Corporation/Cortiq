// One test per number the dashboard used to get wrong.
import { describe, expect, it } from 'vitest';
import { summariseGSC } from './gscSummary';
import { summariseAISearch, type AISearchRow } from './aiSearchTraffic';
import { consentLayers } from './consentLayers';
import { countElementClicks } from './elementClicks';
import { computeGoalHealth } from './goalHealth';
import { loadErrorText } from './loadError';
import { toPageFunnel } from './pageFunnel';
import { readAllRows } from './readAllRows';
import { conversionRateMetric, mobileVsDesktop } from './segmentStats';
import { computeZeroClickRisk } from './zeroClickRisk';

describe('readAllRows', () => {
  const table = Array.from({ length: 2500 }, (_, i) => i);
  // Like hosted PostgREST: never more than 1,000 rows per answer.
  const page = (from: number, to: number) => Promise.resolve({ data: table.slice(from, Math.min(to + 1, from + 1000)), error: null });

  it('reads past the 1,000-row cap without gaps', async () => {
    expect(await readAllRows(page)).toEqual({ rows: table, truncated: false });
  });
  it('says so when it stops at the maximum', async () => {
    const r = await readAllRows(page, { maxRows: 2000 });
    expect([r.rows.length, r.truncated]).toEqual([2000, true]);
    expect((await readAllRows(page, { maxRows: 2500 })).truncated).toBe(false);
  });
  it('throws on a failed page instead of returning part of the rows', async () => {
    await expect(readAllRows((from, to) => (from ? Promise.resolve({ data: null, error: { message: 'timeout' } }) : page(from, to))))
      .rejects.toEqual({ message: 'timeout' });
  });
});

it('a database error keeps its message and code', () => {
  expect(loadErrorText({ message: 'permission denied\nfor table x', code: '42501' })).toBe('permission denied for table x (42501)');
  expect(loadErrorText(null)).toBe('Unknown error');
});

it('Search Console CTR is clicks over impressions, not the mean of the row rates', () => {
  const s = summariseGSC([
    { clicks: 1, impressions: 1, position: 1 },
    { clicks: 10, impressions: 999, position: 11 },
  ]);
  expect(s.avgCtr).toBeCloseTo(0.011);
  expect(s.avgPosition).toBeCloseTo(10.99);
  expect(summariseGSC([]).avgCtr).toBeNull();
});

it('page funnel: unmeasured steps are null, measured zeros stay zero', () => {
  const none = toPageFunnel({ page_visits: 40, form_starts: null, form_submissions: null });
  expect([none.pageVisits, none.formStarts, none.conversionRate, none.dropoffRate]).toEqual([40, null, null, null]);
  const some = toPageFunnel({ page_visits: 40, form_starts: 4, form_submissions: 1, phone_clicks: 0 });
  expect([some.conversionRate, some.dropoffRate, some.phoneClicks]).toEqual([2.5, 75, 0]);
});

it('AI search: a visit without reported time does not lower the average or the bounce rate', () => {
  const row = (id: string, x: Partial<AISearchRow>): AISearchRow => ({
    id, session_id: id, url: '/a', ai_platform: 'chatgpt', landed_at: '2026-12-01T23:30:00Z', pages_viewed: 1, session_duration: null, bounce: false, ...x,
  });
  const s = summariseAISearch([row('1', { session_duration: 60, bounce: true }), row('2', {})], 'Europe/Stockholm');
  expect([s.totalSessions, s.avgSessionDuration, s.bounceRate]).toEqual([2, 60, 100]);
  expect(s.dailyTrend).toEqual([{ date: '2026-12-02', sessions: 2 }]);
  expect(summariseAISearch([row('2', {})]).bounceRate).toBeNull();
});

it('goal health counts sessions, not events, and has no rate without sessions', () => {
  const goals = [{ id: 'g', name: 'Lead', is_primary: true }];
  const event = { event_name: 'Lead', element_selector: null, session_id: 's1', created_at: '2026-12-01T00:00:00Z' };
  const [h] = computeGoalHealth(goals, [event, event, event, event], 10);
  expect([h.conversions, h.firingRate, h.status]).toEqual([4, 0.1, 'healthy']);
  expect(computeGoalHealth(goals, [], 0)[0].firingRate).toBeNull();
});

it('consent impact applies acceptance only to the consent-free base', () => {
  expect(consentLayers({ aggregate: { pageviews: 1000, daysWithData: 30 }, acceptance: 0.4 }))
    .toEqual({ allPageViews: 1000, acceptancePct: 40, ga4Estimate: 400 });
  expect(consentLayers({ aggregate: { pageviews: 0, daysWithData: 0 }, acceptance: 0.4 }).allPageViews).toBeNull();
  expect(consentLayers({ aggregate: null, acceptance: 0.4 }).ga4Estimate).toBeNull();
});

it('element clicks count clicks only', () => {
  const row = (interaction_type: string) => ({ element_id: 'buy', element_tag: 'button', interaction_type, page_views: { url: '/p' } });
  expect(countElementClicks([row('button_click'), row('button_click'), row('form_start')]))
    .toEqual([{ page: '/p', element: 'buy', tag: 'button', clicks: 2 }]);
});

it('segments: the overall rate is weighted and mobile is compared with desktop', () => {
  const m = conversionRateMetric('Conversion rate', [
    { id: 'mobile', name: 'Mobile', sessions: 900, conversions: 9, percentage: 90 },
    { id: 'desktop', name: 'Desktop', sessions: 100, conversions: 10, percentage: 10 },
  ]);
  expect(m.overallValue).toBeCloseTo(1.9);
  expect(mobileVsDesktop(1, 10)).toEqual({ pct: 90, worse: true });
  expect(mobileVsDesktop(1, 0)).toBeNull();
});

it('zero-click risk: one crawl on a quiet site is not a critical risk', () => {
  const hit = (url: string) => ({ url, bot_name: 'GPTBot', bot_type: null, request_type: 'training', detected_at: '2026-12-10T12:00:00Z' });
  const range = { from: '2026-12-01', to: '2026-12-14' };
  const now = new Date('2026-12-20T00:00:00Z');
  const quiet = computeZeroClickRisk([hit('/a')], range, now);
  expect([quiet.pages[0].riskLevel, quiet.summary.overallTrend]).toEqual(['insufficient', 'unknown']);
  expect(computeZeroClickRisk(Array.from({ length: 10 }, () => hit('/a')), range, now).pages[0].riskLevel).toBe('critical');
});
