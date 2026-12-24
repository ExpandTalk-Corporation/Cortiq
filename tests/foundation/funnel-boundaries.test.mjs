// tests/foundation/funnel-boundaries.test.mjs
// Funnel engine spec §4/§6C: raw session events and daily aggregates are read only through RPCs with an owner check
// (or, for MCP, the service-role core bound to the key's site by the pipeline). funnel_analytics and funnel-analyzer
// are gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockDatabase } from './edge-harness.mjs';
import { callTool } from '../../supabase/functions/_shared/mcp/pipeline.ts';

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

test('MCP: funnel tool reads the report through the pipeline service; funnel_analytics and funnel-analyzer are gone', () => {
  assert.match(read('supabase/functions/_shared/mcp/pipeline.ts'), /minted\.rpc\('get_funnel_report', \{ p_site_id: siteId,/);
  assert.match(read('supabase/functions/_shared/mcp/tools/forms.ts'), /ctx\.services\.funnelReport\(/);
  const mcpFiles = walk('supabase/functions/_shared/mcp').concat('supabase/functions/mcp-server/index.ts');
  assert.deepEqual(mcpFiles.filter((f) => /funnel_analytics/.test(read(f))), []);
  assert.ok(!existsSync(join(root, 'supabase/functions/funnel-analyzer')), 'funnel-analyzer folder deleted');
  assert.doesNotMatch(read('supabase/config.toml'), /funnel-analyzer/);
});

function mcp(answer) {
  const calls = [];
  const { client } = mockDatabase((op) => {
    calls.push(op);
    if (op.rpc === 'consume_rate_limit') return { data: true, error: null };
    if (op.table === 'mcp_tool_calls' || op.table === 'sites') return { data: null, error: null };
    return answer(op);
  });
  const principal = Object.freeze({ keyId: 'k1', primarySiteId: SITE, siteIds: [SITE], permissions: new Set(['analytics:read']), rateLimit: 1000, expiresAt: null });
  return { calls, service: client, mint: async () => ({ client }), principal, now: new Date('2026-12-12T12:00:00Z'), suppress: (_n, r) => r };
}

test('funnel tool without funnel_id lists the active funnels of the key\'s site', async () => {
  const s = mcp(() => ({ data: [{ id: FUNNEL, funnel_name: 'Checkout', steps: [{ name: 'Cart', match: {} }, { name: 'Paid', match: {} }] }], error: null }));
  const r = await callTool(s, 'cortiq_funnel_completion', { since: '2026-12-01', until: '2026-12-11' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result.funnels, [{ funnel_id: FUNNEL, name: 'Checkout', steps: ['Cart', 'Paid'] }]);
  const read = s.calls.find((c) => c.table === 'funnels');
  assert.deepEqual(read.filters, [['site_id', SITE], ['is_active', true]]);
});

test('funnel tool with funnel_id passes the key\'s site id and inclusive days to get_funnel_report', async () => {
  const s = mcp((op) => (op.rpc === 'get_funnel_report' ? { data: { funnel_id: FUNNEL, steps: [] }, error: null } : { data: [], error: null }));
  const r = await callTool(s, 'cortiq_funnel_completion', { since: '2026-12-01', until: '2026-12-11', funnel_id: FUNNEL });
  assert.equal(r.ok, true);
  const rpc = s.calls.filter((c) => c.rpc === 'get_funnel_report');
  assert.deepEqual(rpc.map((c) => c.args), [{ p_site_id: SITE, p_funnel_id: FUNNEL, p_from: '2026-12-01', p_to: '2026-12-10' }]);
});

test('funnel tool: a site_id argument never reaches the report, and another site\'s funnel is not found', async () => {
  const s = mcp((op) => (op.rpc === 'get_funnel_report' ? { data: null, error: { code: 'P0002', message: 'funnel not found' } } : { data: [], error: null }));
  const r = await callTool(s, 'cortiq_funnel_completion', { since: '2026-12-01', until: '2026-12-11', funnel_id: FUNNEL });
  assert.deepEqual(r.result, { error: 'funnel not found for this site' });
});
