// F4 (task-9-fixes-r1.md): a handler that silently swallows a DB error and carries on returns
// wrong numbers with no sign anything is wrong. Every read that ignores `error` must instead throw a
// fixed '<table> read failed' message (never the raw DB error text, which could carry schema details).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

const DB_ERROR = { code: '42501', message: 'permission denied for table x' }; // some non-missing-table error
const MISSING_TABLE_ERROR = { code: '42P01', message: 'relation "page_views" does not exist' };
const MISSING_TABLE_ERROR_PGRST = { code: 'PGRST205', message: "Could not find the table 'public.page_views' in the schema cache" };

function clientErroringOn(...tables) {
  return mockDatabase((op) => (tables.includes(op.table) ? { data: null, error: DB_ERROR } : { data: [], error: null, count: 0 })).client;
}

function ctxFor(client, tables) {
  return { db: scopedDb(client, 's1', tables), siteId: 's1', now: new Date() };
}

test('cortiq_sessions_summary throws a fixed message when tracking_sessions fails', async () => {
  const client = clientErroringOn('tracking_sessions');
  await assert.rejects(
    HANDLERS.cortiq_sessions_summary(ctxFor(client, ['tracking_sessions', 'page_views']), {}),
    /^Error: tracking_sessions read failed$/,
  );
});

test('cortiq_sessions_summary throws a fixed message when page_views fails', async () => {
  const client = clientErroringOn('page_views');
  await assert.rejects(
    HANDLERS.cortiq_sessions_summary(ctxFor(client, ['tracking_sessions', 'page_views']), {}),
    /^Error: page_views read failed$/,
  );
});

test('cortiq_bounce_rate throws a fixed message when tracking_sessions fails', async () => {
  const client = clientErroringOn('tracking_sessions');
  await assert.rejects(HANDLERS.cortiq_bounce_rate(ctxFor(client, ['tracking_sessions']), {}), /^Error: tracking_sessions read failed$/);
});

test('cortiq_top_entry_pages throws a fixed message when tracking_sessions fails', async () => {
  const client = clientErroringOn('tracking_sessions');
  await assert.rejects(HANDLERS.cortiq_top_entry_pages(ctxFor(client, ['tracking_sessions', 'page_views']), {}), /^Error: tracking_sessions read failed$/);
});

test('cortiq_top_exit_pages throws a fixed message when page_views fails', async () => {
  const client = clientErroringOn('page_views');
  await assert.rejects(HANDLERS.cortiq_top_exit_pages(ctxFor(client, ['page_views']), {}), /^Error: page_views read failed$/);
});

test('cortiq_pageviews_by_device throws a fixed message when tracking_sessions fails', async () => {
  const client = clientErroringOn('tracking_sessions');
  await assert.rejects(HANDLERS.cortiq_pageviews_by_device(ctxFor(client, ['tracking_sessions']), {}), /^Error: tracking_sessions read failed$/);
});

test('cortiq_ai_vs_human throws a fixed message when ai_search_traffic fails', async () => {
  const client = clientErroringOn('ai_search_traffic');
  await assert.rejects(
    HANDLERS.cortiq_ai_vs_human(ctxFor(client, ['ai_search_traffic', 'tracking_sessions']), {}),
    /^Error: ai_search_traffic read failed$/,
  );
});

test('cortiq_ai_vs_human throws a fixed message when tracking_sessions fails', async () => {
  const client = clientErroringOn('tracking_sessions');
  await assert.rejects(
    HANDLERS.cortiq_ai_vs_human(ctxFor(client, ['ai_search_traffic', 'tracking_sessions']), {}),
    /^Error: tracking_sessions read failed$/,
  );
});

test('cortiq_describe_schema throws a fixed message when ai_search_traffic fails', async () => {
  const client = clientErroringOn('ai_search_traffic');
  await assert.rejects(HANDLERS.cortiq_describe_schema(ctxFor(client, ['ai_search_traffic']), {}), /^Error: ai_search_traffic read failed$/);
});

// M5 (final-fixes.md): the session-level fallback is only for a missing journey table (isMissingTableError);
// any other error on ai_agent_journey_steps throws, like every other handler (F4).
test('cortiq_ai_agent_journey throws on a non-missing-table error and never reads the fallback', async () => {
  const seen = [];
  const { client } = mockDatabase((op) => {
    seen.push(op.table);
    if (op.table === 'ai_agent_journey_steps') return { data: null, error: DB_ERROR };
    return { data: [{ bot_name: 'GPTBot' }], error: null };
  });
  await assert.rejects(
    HANDLERS.cortiq_ai_agent_journey(ctxFor(client, ['ai_agent_journey_steps', 'ai_agent_sessions']), {}),
    /^Error: ai_agent_journey_steps read failed$/,
  );
  assert.ok(!seen.includes('ai_agent_sessions'));
});

test('cortiq_ai_agent_journey throws when the journey table is missing and the fallback read fails', async () => {
  const { client } = mockDatabase((op) => {
    if (op.table === 'ai_agent_journey_steps') return { data: null, error: MISSING_TABLE_ERROR };
    if (op.table === 'ai_agent_sessions') return { data: null, error: DB_ERROR };
    return { data: [], error: null };
  });
  await assert.rejects(
    HANDLERS.cortiq_ai_agent_journey(ctxFor(client, ['ai_agent_journey_steps', 'ai_agent_sessions']), {}),
    /^Error: ai_agent_sessions read failed$/,
  );
});

// F6 (task-10-fixes-r1.md): this mock used stale ai_platform/pages_viewed fields that ai_agent_sessions
// does not have — the real columns are bot_name/bot_type/conversion_page/total_pages_viewed (ai.ts).
for (const [label, missing] of [['42P01', MISSING_TABLE_ERROR], ['PGRST205', MISSING_TABLE_ERROR_PGRST]]) {
  test(`cortiq_ai_agent_journey falls back to session-level data when the journey table is missing (${label})`, async () => {
    const { client } = mockDatabase((op) => {
      if (op.table === 'ai_agent_journey_steps') return { data: null, error: missing };
      if (op.table === 'ai_agent_sessions') return { data: [{ bot_name: 'GPTBot', bot_type: 'training', conversion_page: 'https://a.example.test/x', total_pages_viewed: 3 }], error: null };
      return { data: [], error: null };
    });
    const out = await HANDLERS.cortiq_ai_agent_journey(ctxFor(client, ['ai_agent_journey_steps', 'ai_agent_sessions']), {});
    assert.equal(out.note, 'Showing session-level data (journey steps not available)');
    assert.equal(out.ai_journey.length, 1);
    assert.equal(out.ai_journey[0].bot_name, 'GPTBot');
    assert.equal(out.ai_journey[0].bot_type, 'training');
    assert.equal(out.ai_journey[0].conversion_page, '/x');
    assert.equal(out.ai_journey[0].total_pages_viewed, 3);
  });
}

test('cortiq_web_vitals returns "not available" only when web_vitals itself is missing (42P01)', async () => {
  const { client } = mockDatabase((op) => (op.table === 'web_vitals' ? { data: null, error: MISSING_TABLE_ERROR } : { data: [], error: null }));
  const out = await HANDLERS.cortiq_web_vitals(ctxFor(client, ['web_vitals']), {});
  assert.equal(out.note, 'Web Vitals not available for this period');
});

test('cortiq_web_vitals treats PGRST205 the same as 42P01', async () => {
  const { client } = mockDatabase((op) => (op.table === 'web_vitals' ? { data: null, error: MISSING_TABLE_ERROR_PGRST } : { data: [], error: null }));
  const out = await HANDLERS.cortiq_web_vitals(ctxFor(client, ['web_vitals']), {});
  assert.equal(out.note, 'Web Vitals not available for this period');
});

test('cortiq_web_vitals throws on any other web_vitals error', async () => {
  const client = clientErroringOn('web_vitals');
  await assert.rejects(HANDLERS.cortiq_web_vitals(ctxFor(client, ['web_vitals']), {}), /^Error: web_vitals read failed$/);
});
