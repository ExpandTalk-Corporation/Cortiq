// Small-count suppression in MCP output (spec §5.5, 2026-12-14): every catalog tool has a rule, the pipeline
// applies it, and no group under the threshold reaches the caller.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mockDatabase } from './edge-harness.mjs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { callTool } from '../../supabase/functions/_shared/mcp/pipeline.ts';
import {
  SMALL_COUNT_LABEL, SMALL_COUNT_MIN, SMALL_COUNT_RULES, suppressSmallCounts,
} from '../../supabase/functions/_shared/mcp/small-counts.ts';

const S = (name, r) => suppressSmallCounts(name, r);

test('every catalog tool has a rule and no rule names an unknown tool', () => {
  assert.deepEqual(Object.keys(SMALL_COUNT_RULES).sort(), CATALOG.map((t) => t.name).sort());
  assert.equal(SMALL_COUNT_MIN, 5);
});

test('a tool without a rule fails closed', () => {
  assert.throws(() => S('cortiq_unknown', { pages: [] }), /no small-count rule/);
});

test('list rows under 5 are left out and counted; 0 and ≥5 stay', () => {
  const out = S('cortiq_top_pages', { pages: [
    { url: '/a', pageviews: 40, unique_sessions: 12 },
    { url: '/b', pageviews: 9, unique_sessions: 4 },     // many views, few sessions: hidden
    { url: '/c', pageviews: 5, unique_sessions: 5 },
    { url: '/d', pageviews: 1, unique_sessions: 1 },
  ], window: {} });
  assert.deepEqual(out.pages.map((p) => p.url), ['/a', '/c']);
  assert.equal(out.suppressed_groups, 2);
  assert.match(out.privacy_note, /fewer than 5/);
  const clean = S('cortiq_top_pages', { pages: [{ url: '/a', unique_sessions: 6 }] });
  assert.equal(clean.suppressed_groups, 0);
  assert.equal('privacy_note' in clean, false);
});

test('totals next to a list are recomputed from the shown rows', () => {
  const clicks = S('cortiq_click_counts', { elements: [{ element_tag: 'a', clicks: 20 }, { element_tag: 'b', clicks: 3 }], total_clicks: 23 });
  assert.equal(clicks.total_clicks, 20);
  const grid = S('cortiq_heatmap_grid', { url: '/', grid: [{ vx_pct: 1, vy_pct: 1, clicks: 7 }, { vx_pct: 2, vy_pct: 2, clicks: 1 }], total_clicks: 8 });
  assert.equal(grid.total_clicks, 7);
  assert.equal(grid.grid.length, 1);
});

test('device shares are of the shown sessions, so a hidden row is not 100 − Σ shown', () => {
  const out = S('cortiq_pageviews_by_device', { by_device: [
    { device_type: 'desktop', sessions: 30, pct_of_total: 85.7 },
    { device_type: 'mobile', sessions: 3, pct_of_total: 8.6 },
    { device_type: 'tablet', sessions: 2, pct_of_total: 5.7 },
  ] });
  assert.deepEqual(out.by_device.map((d) => [d.device_type, d.pct_of_total]), [['desktop', 100]]);
  assert.equal(out.suppressed_groups, 2);
});

test('single figures under 5 become the label and their averages and rates null', () => {
  const sum = S('cortiq_sessions_summary', { total_sessions: 3, unique_visitors: 3, total_pageviews: 4, avg_session_duration_seconds: 80, bounce_rate_pct: 33.3 });
  assert.deepEqual(sum, { total_sessions: SMALL_COUNT_LABEL, unique_visitors: SMALL_COUNT_LABEL, total_pageviews: SMALL_COUNT_LABEL,
    avg_session_duration_seconds: null, bounce_rate_pct: null, privacy_note: sum.privacy_note });
  const big = S('cortiq_sessions_summary', { total_sessions: 50, unique_visitors: 50, total_pageviews: 120, avg_session_duration_seconds: 80, bounce_rate_pct: 40 });
  assert.equal(big.total_sessions, 50);
  assert.equal(big.avg_session_duration_seconds, 80);
  const zero = S('cortiq_bounce_rate', { total_sessions: 0, bounces: 0, bounce_rate_pct: 0 });
  assert.equal(zero.total_sessions, 0);
  const b = S('cortiq_bounce_rate', { total_sessions: 2, bounces: 1, bounce_rate_pct: 50 });
  assert.deepEqual([b.total_sessions, b.bounces, b.bounce_rate_pct], [SMALL_COUNT_LABEL, null, null]);
});

test('daily series keeps every day; days with 1–4 sessions show the label', () => {
  const out = S('cortiq_daily_visitors', { daily_visitors: [
    { date: '2026-12-01', sessions: 0 }, { date: '2026-12-02', sessions: 2 }, { date: '2026-12-03', sessions: 9 },
  ] });
  assert.deepEqual(out.daily_visitors.map((d) => d.sessions), [0, SMALL_COUNT_LABEL, 9]);
});

test('crawler rows stay; agentic and unknown bot rows under 5 are left out', () => {
  const out = S('cortiq_ai_bot_analysis', { bots: [
    { bot_name: 'GPTBot', category: 'training', requests: 1 },
    { bot_name: 'PerplexityBot', category: 'citation', requests: 2 },
    { bot_name: 'ChatGPT-User', category: 'agentic', requests: 3 },
    { bot_name: 'Odd', category: 'unknown', requests: 1 },
  ] });
  assert.deepEqual(out.bots.map((b) => b.bot_name), ['GPTBot', 'PerplexityBot']);
});

test('journey fallback never returns a single agent session', () => {
  const row = { bot_name: 'Claude-User', bot_type: 'agentic', conversion_page: '/buy', total_pages_viewed: 3 };
  const out = S('cortiq_ai_agent_journey', { ai_journey: [...Array(6)].map(() => ({ ...row })).concat([{ ...row, conversion_page: '/x' }]) });
  assert.deepEqual(out.ai_journey, [{ bot_name: 'Claude-User', bot_type: 'agentic', conversion_page: '/buy', sessions: 6 }]);
  assert.equal(out.suppressed_groups, 1);
});

test('ai vs human hides small figures in both halves', () => {
  const out = S('cortiq_ai_vs_human', { comparison: {
    ai_agents: { sessions: 2 }, all_visitors: { sessions: 4, avg_duration_seconds: 10, bounce_rate_pct: 50, avg_pages_per_session: 2 },
  } });
  assert.equal(out.comparison.ai_agents.sessions, SMALL_COUNT_LABEL);
  assert.deepEqual(out.comparison.all_visitors, { sessions: SMALL_COUNT_LABEL, avg_duration_seconds: null, bounce_rate_pct: null, avg_pages_per_session: null });
});

test('the pipeline applies the rule: a one-session page never reaches the caller', async () => {
  const { client } = mockDatabase((op) => {
    if (op.rpc === 'consume_rate_limit') return { data: true, error: null };
    if (op.table === 'mcp_tool_calls') return { data: null, error: null };
    return { data: op.range && op.range[0] > 0 ? [] : [{ url: '/only-me', session_id: 's-1', viewed_at: '2026-01-02' }], error: null };
  });
  const principal = Object.freeze({ keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 1000, expiresAt: null });
  const r = await callTool({ service: client, mint: async () => ({ client }), principal }, 'cortiq_top_pages', {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.result.pages, []);
  assert.equal(r.result.suppressed_groups, 1);
  assert.ok(!JSON.stringify(r.result).includes('/only-me'));
});

test('describe_schema tells the caller about the threshold', () => {
  const meta = readFileSync(new URL('../../supabase/functions/_shared/mcp/tools/meta.ts', import.meta.url), 'utf8');
  assert.ok(meta.includes(`fewer than ${SMALL_COUNT_MIN} sessions or events`));
  assert.ok(meta.includes(`"${SMALL_COUNT_LABEL}"`));
});

test('funnel report: steps keep their order, a step from 1–4 visits shows "<5" and its rates are null', () => {
  const r = suppressSmallCounts('cortiq_funnel_completion', {
    steps: [
      { index: 1, name: 'A', visits: 40, conversion_from_previous: null, conversion_from_first: 1, drop_off: null },
      { index: 2, name: 'B', visits: 3, conversion_from_previous: 0.075, conversion_from_first: 0.075, drop_off: 37 },
      { index: 3, name: 'C', visits: 0, conversion_from_previous: 0, conversion_from_first: 0, drop_off: 3 },
    ],
    page_scope_visits: 2,
  });
  assert.deepEqual(r.steps.map((s) => s.visits), [40, '<5', 0]);
  assert.deepEqual([r.steps[1].drop_off, r.steps[1].conversion_from_first, r.steps[2].drop_off], [null, null, null]);
  assert.equal(r.page_scope_visits, '<5');
  assert.ok(r.privacy_note);
});
