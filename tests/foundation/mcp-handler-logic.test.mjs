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
      const inCond = op.conditions.find((c) => c.op === 'in' && c.column === 'session_id');
      const ids = inCond ? inCond.value : [];
      return { data: PV_ROWS.filter((r) => ids.includes(r.session_id)), error: null };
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
