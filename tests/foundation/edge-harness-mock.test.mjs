import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';

test('mockDatabase records every filter kind and range', async () => {
  const ops = [];
  const { client } = mockDatabase((op) => { ops.push(op); return { data: [], error: null }; });
  await client.from('t').select('a').eq('site_id', 's1').lt('x', 5).lte('y', 6).gte('z', 1)
    .like('url', '/p%').ilike('u', '%a%').neq('k', 'v').is('d', null).in('id', [1]).range(0, 999);
  const op = ops[0];
  assert.deepEqual(Object.fromEntries(op.filters), { site_id: 's1' });
  assert.deepEqual(op.conditions.map((c) => c.op), ['eq', 'lt', 'lte', 'gte', 'like', 'ilike', 'neq', 'is', 'in']);
  assert.deepEqual(op.range, [0, 999]);
});

test('rpc with no explicit mockDatabase resolver routes through resolve and is recorded', async () => {
  const ops = [];
  const { client, calls } = mockDatabase((op) => { ops.push(op); return { data: 'ok', error: null }; });
  const res = await client.rpc('my_fn', { a: 1 });
  assert.deepEqual(res, { data: 'ok', error: null });
  assert.deepEqual(ops, [{ rpc: 'my_fn', args: { a: 1 }, type: 'rpc' }]);
  assert.deepEqual(calls, ops);
});

test('an explicit mockDatabase rpc argument is used directly and not recorded', async () => {
  const { client, calls } = mockDatabase(
    () => { throw new Error('resolve should not be called for rpc here'); },
    async () => ({ data: true, error: null }),
  );
  assert.deepEqual(await client.rpc('other_fn', {}), { data: true, error: null });
  assert.deepEqual(calls, []);
});
