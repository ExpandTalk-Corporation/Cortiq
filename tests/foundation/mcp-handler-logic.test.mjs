// Handler-level business-logic regressions that aren't about privacy or isolation (spec §5.2/§5.5
// cover those elsewhere). F1: tracking_sessions.id (uuid) is what page_views.session_id actually
// references — tracking_sessions.session_id is a separate client-generated TEXT value. A handler that
// keys its per-session lookups by the wrong one silently loses every match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

test('cortiq_top_entry_pages only counts a real single-page-view session as a bounce', async () => {
  const TS_ROWS = [
    { id: 'tsA', session_id: 'sess_a_text', page_views: 1 },
    { id: 'tsB', session_id: 'sess_b_text', page_views: 2 },
  ];
  const PV_ROWS = [
    { url: '/landing-a', session_id: 'tsA', viewed_at: '2026-01-01T00:00:00Z' },
    { url: '/landing-b', session_id: 'tsB', viewed_at: '2026-01-01T00:00:00Z' },
    { url: '/other', session_id: 'tsB', viewed_at: '2026-01-01T00:05:00Z' },
  ];
  const { client } = mockDatabase((op) => {
    if (op.table === 'tracking_sessions') return { data: TS_ROWS, error: null };
    if (op.table === 'page_views') {
      return { data: PV_ROWS, error: null };
    }
    return { data: [], error: null };
  });
  const db = scopedDb(client, 's1', ['tracking_sessions', 'page_views']);
  const out = await HANDLERS.cortiq_top_entry_pages({ db, siteId: 's1', now: new Date() }, {});
  const byUrl = Object.fromEntries(out.entry_pages.map((e) => [e.url, e]));
  assert.equal(byUrl['/landing-a'].sessions, 1);
  assert.equal(byUrl['/landing-a'].bounces, 1, 'session tsA has 1 page view: a real bounce');
  assert.equal(byUrl['/landing-b'].sessions, 1);
  assert.equal(byUrl['/landing-b'].bounces, 0, 'session tsB has 2 page views: must not count as a bounce');
});

test('cortiq_top_entry_pages defaults a missing page_views to 1 (bounce), not NaN', async () => {
  // Number(undefined) is NaN, and NaN ?? 1 stays NaN — `??` only intercepts null/undefined, not NaN.
  // No page_views key at all reproduces exactly that: s.page_views reads as undefined.
  const TS_ROWS = [{ id: 'tsA', session_id: 'sess_a_text' }];
  const PV_ROWS = [{ url: '/landing-a', session_id: 'tsA', viewed_at: '2026-01-01T00:00:00Z' }];
  const { client } = mockDatabase((op) => {
    if (op.table === 'tracking_sessions') return { data: TS_ROWS, error: null };
    if (op.table === 'page_views') return { data: PV_ROWS, error: null };
    return { data: [], error: null };
  });
  const db = scopedDb(client, 's1', ['tracking_sessions', 'page_views']);
  const out = await HANDLERS.cortiq_top_entry_pages({ db, siteId: 's1', now: new Date() }, {});
  assert.equal(out.entry_pages[0].sessions, 1);
  assert.equal(out.entry_pages[0].bounces, 1, 'a session with no recorded page_views must default to a bounce, not be dropped by a NaN comparison');
  assert.equal(out.entry_pages[0].bounce_rate_pct, 100);
});

test('cortiq_daily_visitors shows a day without sessions as 0', async () => {
  const rows = [
    { session_id: 'a', started_at: '2026-12-04T22:06:00Z' },
    { session_id: 'b', started_at: '2026-12-06T09:32:00Z' },
    { session_id: 'c', started_at: '2026-12-06T10:00:00Z' },
  ];
  const { client } = mockDatabase((op) => ({ data: op.table === 'tracking_sessions' ? rows : [], error: null }));
  const db = scopedDb(client, 's1', ['tracking_sessions']);
  const out = await HANDLERS.cortiq_daily_visitors({ db, siteId: 's1', now: new Date() }, { since: '2026-12-03', until: '2026-12-07' });
  assert.deepEqual(out.daily_visitors, [
    { date: '2026-12-03', sessions: 0 },
    { date: '2026-12-04', sessions: 1 },
    { date: '2026-12-05', sessions: 0 },
    { date: '2026-12-06', sessions: 2 },
  ], 'until is exclusive, so 2026-12-07 is not listed');
});

test('cortiq_daily_visitors fills at most the last 400 days of a long window', async () => {
  const { client } = mockDatabase(() => ({ data: [{ session_id: 'a', started_at: '2020-06-01T12:00:00Z' }], error: null }));
  const db = scopedDb(client, 's1', ['tracking_sessions']);
  const out = await HANDLERS.cortiq_daily_visitors({ db, siteId: 's1', now: new Date() }, { since: '2020-01-01', until: '2026-12-08' });
  assert.equal(out.daily_visitors.length, 401, '400 filled days plus the one older day with data');
  assert.deepEqual(out.daily_visitors[0], { date: '2020-06-01', sessions: 1 });
  assert.equal(out.daily_visitors.at(-1).date, '2026-12-07');
});

// Site time zone (spec 2026-12-04-site-timezone-design.md): MCP windows follow sites.timezone like ai-assistant.
const STO = 'Europe/Stockholm';

test('MCP windows: bare dates are local midnights, default = last 7 local days, UTC without a zone', async () => {
  const { windowOf } = await import('../../supabase/functions/_shared/mcp/tools/common.ts');
  const now = new Date('2026-10-25T23:30:00Z'); // 00:30 on 26 Oct in Stockholm
  assert.deepEqual(windowOf({}, { now, timeZone: STO }), {
    since: '2026-10-18T22:00:00.000Z', until: '2026-10-26T23:00:00.000Z',
    sinceDay: '2026-10-19', untilDay: '2026-10-27', timeZone: STO,
  });
  const w = windowOf({ since: '2026-10-25', until: '2026-10-26' }, { now, timeZone: STO });
  assert.equal(w.since, '2026-10-24T22:00:00.000Z', 'CEST midnight');
  assert.equal(w.until, '2026-10-25T23:00:00.000Z', 'CET midnight: the DST day is 25 h');
  assert.equal(windowOf({}, { now }).until, '2026-10-26T00:00:00.000Z', 'no zone = UTC');
  assert.equal(windowOf({ since: '2026-10-25' }, { now, timeZone: 'Not/AZone' }).since, '2026-10-25T00:00:00.000Z', 'invalid zone = UTC');
});

test('cortiq_daily_visitors buckets by the site day and queries local-midnight bounds', async () => {
  const rows = [
    { session_id: 'a', started_at: '2026-12-04T23:30:00Z' }, // 00:30 on 5 Dec in Stockholm
    { session_id: 'b', started_at: '2026-12-05T22:59:00Z' }, // 23:59 on 5 Dec
  ];
  const ops = [];
  const { client } = mockDatabase((op) => { ops.push(op); return { data: op.table === 'tracking_sessions' ? rows : [], error: null }; });
  const db = scopedDb(client, 's1', ['tracking_sessions']);
  const out = await HANDLERS.cortiq_daily_visitors({ db, siteId: 's1', now: new Date(), timeZone: STO }, { since: '2026-12-04', until: '2026-12-06' });
  assert.deepEqual(out.daily_visitors, [{ date: '2026-12-04', sessions: 0 }, { date: '2026-12-05', sessions: 2 }]);
  assert.equal(out.time_zone, STO);
  const gte = ops[0].conditions.find((c) => c.op === 'gte' && c.column === 'started_at');
  const lt = ops[0].conditions.find((c) => c.op === 'lt' && c.column === 'started_at');
  assert.equal(gte.value, '2026-12-03T23:00:00.000Z');
  assert.equal(lt.value, '2026-12-05T23:00:00.000Z');
});

test('date-keyed tables are filtered by local day labels, not by cut UTC instants', async () => {
  const ops = [];
  const { client } = mockDatabase((op) => { ops.push(op); return { data: [], error: null }; });
  const ctx = (tables) => ({ db: scopedDb(client, 's1', tables), siteId: 's1', now: new Date(), timeZone: STO });
  await HANDLERS.cortiq_top_outbound(ctx(['link_click_counts']), { since: '2026-12-04', until: '2026-12-06' });
  for (const [table, col] of [['link_click_counts', 'day']]) {
    const op = ops.find((o) => o.table === table);
    assert.equal(op.conditions.find((c) => c.op === 'gte' && c.column === col).value, '2026-12-04', table);
    assert.equal(op.conditions.find((c) => c.op === 'lt' && c.column === col).value, '2026-12-06', table);
  }
});

const NOW = new Date('2026-01-02T00:00:00Z');
const run = async (tool, tables, extra = {}, input = {}) => {
  const seen = [];
  const { client } = mockDatabase((op) => { seen.push(op); return { data: tables[op.table] ?? [], error: null }; });
  const db = scopedDb(client, 's1', Object.keys(tables));
  return { out: await HANDLERS[tool]({ db, siteId: 's1', now: NOW, ...extra }, input), seen };
};

test('cortiq_top_exit_pages: the last page view of each session, not the never-written exit_page column', async () => {
  const { out } = await run('cortiq_top_exit_pages', { page_views: [
    { url: '/thanks', session_id: 'a', viewed_at: '2026-01-01T00:05:00Z' },
    { url: '/start', session_id: 'a', viewed_at: '2026-01-01T00:00:00Z' },
    { url: '/start', session_id: 'b', viewed_at: '2026-01-01T00:00:00Z' },
  ] });
  assert.deepEqual(Object.fromEntries(out.exit_pages.map((e) => [e.url, e.exit_sessions])), { '/thanks': 1, '/start': 1 });
});

test('cortiq_avg_engagement_time: gap to the next view; a page with only last views is null, never 0', async () => {
  const { out } = await run('cortiq_avg_engagement_time', { page_views: [
    { url: 'https://x.se/a', session_id: 's', viewed_at: '2026-01-01T00:00:00Z' },
    { url: 'https://x.se/b', session_id: 's', viewed_at: '2026-01-01T00:00:40Z' },
    { url: 'https://x.se/a', session_id: 't', viewed_at: '2026-01-01T00:00:00Z' },
    { url: 'https://x.se/b', session_id: 't', viewed_at: '2026-01-01T09:00:00Z' },
  ] });
  const by = Object.fromEntries(out.engagement.map((e) => [e.url, e]));
  assert.equal(by['/a'].avg_time_on_page_ms, 40_000, 'a nine-hour gap is not time on page');
  assert.equal(by['/b'].avg_time_on_page_ms, null);
});

test('cortiq_click_counts asks for the types the tracker writes', async () => {
  const { seen } = await run('cortiq_click_counts', { user_interactions: [], tracking_sessions: [{ id: 'a' }], page_views: [] }).catch((e) => { throw e; });
  const op = seen.find((o) => o.table === 'user_interactions');
  if (op) assert.ok(op.conditions.some((c) => c.op === 'in' && c.column === 'interaction_type' && c.value.includes('button_click')));
  else assert.fail('user_interactions was not read');
});

test('cortiq_heatmap_grid counts clicks only, on the asked page only', async () => {
  const { out, seen } = await run('cortiq_heatmap_grid', { heatmap_data: [
    { url: 'https://x.se/pris', grid_x: 1, grid_y: 1 }, { url: 'https://x.se/priser', grid_x: 1, grid_y: 1 },
  ] }, {}, { url: '/pris' });
  assert.ok(seen[0].conditions.some((c) => c.column === 'interaction_type' && c.value === 'click'));
  assert.match(JSON.stringify(out), /"clicks":1\b|"count":1\b|"total_clicks":1\b/);
});

test('a read that reaches the row cap reports it', async () => {
  let cap = null;
  await run('cortiq_top_exit_pages', { page_views: Array.from({ length: 5 }, (_, i) => ({ url: '/', session_id: String(i), viewed_at: '2026-01-01T00:00:00Z' })) },
    { maxRows: 5, partial: (n) => { cap = n; } });
  assert.equal(cap, 5);
});
