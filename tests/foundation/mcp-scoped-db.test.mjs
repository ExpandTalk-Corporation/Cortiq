import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

const ops = [];
const { client } = mockDatabase((op) => {
  ops.push(op);
  if (op.table === 'tracking_sessions') return { data: [{ session_id: 'x1' }, { session_id: 'x2' }], error: null };
  if (op.table === 'sites') return { data: [{ id: 's1', name: 'Site', domain: 'a.example.test', created_at: null }], error: null };
  return { data: [], error: null };
});

test('select is always site-scoped and limited to declared tables', async () => {
  ops.length = 0;
  const db = scopedDb(client, 's1', ['page_views']);
  await db.select('page_views', 'url').gte('viewed_at', '2026-01-01');
  assert.deepEqual(Object.fromEntries(ops[0].filters), { site_id: 's1' });
  assert.throws(() => db.select('ai_bot_traffic', 'url'), /not declared/);
  assert.throws(() => scopedDb(client, 's1', ['sites']).select('sites', 'id'), /not site-scoped/);
  assert.throws(() => scopedDb(client, 's1', ['user_interactions']).select('user_interactions', 'id'), /not site-scoped/);
});

test('site() reads only the own site by id', async () => {
  ops.length = 0;
  const site = await scopedDb(client, 's1', ['sites']).site();
  assert.equal(site.id, 's1');
  assert.deepEqual(Object.fromEntries(ops[0].filters), { id: 's1' });
  await assert.rejects(scopedDb(client, 's1', ['page_views']).site(), /not declared/);
});

test('bySessions accepts only ids issued by the same scoped db', async () => {
  ops.length = 0;
  const db = scopedDb(client, 's1', ['tracking_sessions', 'user_interactions', 'page_views']);
  const ids = await db.siteSessionIds('2026-01-01', '2026-02-01');
  assert.deepEqual([...ids], ['x1', 'x2']);
  assert.ok(Object.isFrozen(ids));
  assert.deepEqual(Object.fromEntries(ops[0].filters), { site_id: 's1' });
  await db.bySessions('user_interactions', 'element_tag', ids, (q) => q.eq('interaction_type', 'click'));
  const ui = ops.find((o) => o.table === 'user_interactions');
  assert.deepEqual(ui.conditions.find((c) => c.op === 'in'), { op: 'in', column: 'session_id', value: ['x1', 'x2'] });
  assert.ok(!ui.filters.some(([k]) => k === 'site_id'), 'user_interactions has no site_id column, so bySessions adds none');
  await db.bySessions('page_views', 'url', ids);
  const pv = ops.find((o) => o.table === 'page_views');
  assert.deepEqual(Object.fromEntries(pv.filters), { site_id: 's1' }, 'bySessions adds site_id for a site-scoped table even with no extra()');
  await assert.rejects(db.bySessions('user_interactions', 'x', ['forged']), /siteSessionIds/);
  const other = scopedDb(client, 's2', ['tracking_sessions', 'user_interactions', 'page_views']);
  await assert.rejects(other.bySessions('user_interactions', 'x', ids), /siteSessionIds/);
});
