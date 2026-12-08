import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';

const ops = [];
const { client } = mockDatabase((op) => {
  ops.push(op);
  // id is the UUID primary key tracking_sessions.id; session_id is the separate client-generated TEXT
  // value. Fixture carries both, distinct, so a test reading the wrong one is caught immediately.
  if (op.table === 'tracking_sessions') return { data: [{ id: 'x1', session_id: 'sess_x1' }, { id: 'x2', session_id: 'sess_x2' }], error: null };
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
  // F3: sites.site_name is the real column (no plain `name` column exists); the select must alias it.
  // A revert to a plain 'name' column would still pass the mock fixture above (which answers with a
  // `name` key regardless of the requested columns) but fails this explicit check on the query string.
  assert.equal(ops[0].columns, 'id, name:site_name, domain, created_at');
  await assert.rejects(scopedDb(client, 's1', ['page_views']).site(), /not declared/);
});

test('cortiq_list_sites derives name from the real site_name column, not a literal name column', async () => {
  // Unlike the fixture above (which answers with a `name` key regardless of the requested columns),
  // this mock simulates PostgREST's actual column-alias rewrite ('alias:column' in the select string
  // comes back keyed by alias) against a row that only ever has site_name. A handler or scoped-db
  // select reverted to a plain 'name' column would get `undefined` here and fail this test.
  const { client: aliasingClient } = mockDatabase((op) => {
    if (op.table !== 'sites') return { data: [], error: null };
    const raw = { id: 's1', site_name: 'Real Site', domain: 'a.example.test', created_at: null };
    const out = {};
    for (const part of op.columns.split(',').map((s) => s.trim())) {
      const [alias, col] = part.includes(':') ? part.split(':') : [part, part];
      out[alias] = raw[col];
    }
    return { data: [out], error: null };
  });
  const db = scopedDb(aliasingClient, 's1', ['sites']);
  const out = await HANDLERS.cortiq_list_sites({ db, siteId: 's1', now: new Date() }, {});
  assert.equal(out.sites[0].name, 'Real Site');
});

test('select rejects embedded/nested selects', async () => {
  const db = scopedDb(client, 's1', ['page_views']);
  assert.throws(() => db.select('page_views', 'url, sites(name)'), /embedded select/);
  assert.throws(() => db.select('page_views', 'url, *'), /embedded select/);
  assert.throws(() => db.select('page_views', '*'), /embedded select/);
  // Aliases with ':' must still work (site() relies on this).
  assert.doesNotThrow(() => db.select('page_views', 'url:page_url'));
});

test('bySessions accepts only ids issued by the same scoped db', async () => {
  ops.length = 0;
  const db = scopedDb(client, 's1', ['tracking_sessions', 'user_interactions', 'page_views']);
  const ids = await db.siteSessionIds('2026-01-01', '2026-02-01');
  // F1: tracking_sessions.session_id is TEXT (client value); page_views/user_interactions.session_id are
  // UUID FKs to tracking_sessions.id. Issuing session_id would send a TEXT value into a uuid filter
  // (Postgres 22P02) and would rest the capability token on a client-controlled string.
  assert.equal(ops[0].columns, 'id', 'siteSessionIds must select tracking_sessions.id, not session_id');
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
