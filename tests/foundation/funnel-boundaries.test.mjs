// tests/foundation/funnel-boundaries.test.mjs
// Funnel engine spec §4/§6C: raw session events and daily aggregates are read only through RPCs with an owner check
// (or, for MCP, the service-role core with the key's site id). funnel_analytics and funnel-analyzer are gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockDatabase } from './edge-harness.mjs';
import { funnelCompletion, mcpDateRange } from '../../supabase/functions/_shared/mcp-funnels.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const walk = (dir) => readdirSync(join(root, dir)).flatMap((name) => {
  const rel = `${dir}/${name}`;
  return statSync(join(root, rel)).isDirectory() ? walk(rel) : [rel];
});

const SITE = '11111111-1111-4111-8111-111111111111';
const FUNNEL = 'f0000000-0000-4000-8000-000000000001';

test('no frontend code reads session_events or funnel_daily directly', () => {
  const files = walk('src').filter((f) => /\.(tsx?|jsx?)$/.test(f) && !f.startsWith('src/integrations/'));
  const hits = files.filter((f) => /from\(['"](session_events|funnel_daily)['"]\)/.test(read(f)));
  assert.deepEqual(hits, []);
});

test('no Edge Function selects session_events or funnel_daily rows', () => {
  // Writes go through record_session_event; reads through the report RPCs.
  const files = walk('supabase/functions').filter((f) => /\.(ts|js|mjs)$/.test(f));
  const hits = files.filter((f) => /from\(['"](session_events|funnel_daily)['"]\)/.test(read(f)));
  assert.deepEqual(hits, []);
});

test('MCP: funnel tool calls funnel_report_core; funnel_analytics and funnel-analyzer are gone', () => {
  const mcp = read('supabase/functions/mcp-server/index.ts');
  assert.match(mcp, /funnelCompletion\(supabase, siteId,/);
  assert.match(read('supabase/functions/_shared/mcp-funnels.ts'), /rpc\('funnel_report_core'/);
  assert.doesNotMatch(mcp, /funnel_analytics/);
  assert.ok(!existsSync(join(root, 'supabase/functions/funnel-analyzer')), 'funnel-analyzer folder deleted');
  assert.doesNotMatch(read('supabase/config.toml'), /funnel-analyzer/);
});

test('mcpDateRange: exclusive until becomes the inclusive day before', () => {
  assert.deepEqual(mcpDateRange('2026-12-01', '2026-12-11'), { from: '2026-12-01', to: '2026-12-10' });
  assert.deepEqual(mcpDateRange('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'), { from: '2026-12-01', to: '2026-12-01' });
});

test('funnelCompletion without funnel_id lists the active funnels of the key\'s site', async () => {
  const d = mockDatabase((op) => ({
    data: [{ id: FUNNEL, funnel_name: 'Checkout', steps: [{ name: 'Cart', match: {} }, { name: 'Paid', match: {} }] }],
    error: null,
  }));
  const r = await funnelCompletion(d.client, SITE, { since: '2026-12-01', until: '2026-12-11' });
  assert.deepEqual(r.funnels, [{ funnel_id: FUNNEL, name: 'Checkout', steps: ['Cart', 'Paid'] }]);
  assert.deepEqual(d.calls[0].filters, [['site_id', SITE], ['is_active', true]]);
});

test('funnelCompletion with funnel_id passes the key\'s site id and inclusive dates to funnel_report_core', async () => {
  const rpcCalls = [];
  const d = mockDatabase(() => ({ data: [], error: null }), async (name, args) => {
    rpcCalls.push({ name, args });
    return { data: { funnel_id: FUNNEL, steps: [] }, error: null };
  });
  const r = await funnelCompletion(d.client, SITE, { since: '2026-12-01', until: '2026-12-11', funnel_id: FUNNEL });
  assert.deepEqual(rpcCalls, [{ name: 'funnel_report_core', args: { p_site_id: SITE, p_funnel_id: FUNNEL, p_from: '2026-12-01', p_to: '2026-12-10' } }]);
  assert.deepEqual(r.window, { from: '2026-12-01', to: '2026-12-10' });
});

test('funnelCompletion: another site\'s funnel gives a not-found answer, not an exception', async () => {
  const d = mockDatabase(() => ({ data: [], error: null }), async () => ({ data: null, error: { code: 'P0002', message: 'funnel not found' } }));
  const r = await funnelCompletion(d.client, SITE, { since: '2026-12-01', until: '2026-12-11', funnel_id: FUNNEL });
  assert.deepEqual(r, { error: 'funnel not found for this site' });
});
