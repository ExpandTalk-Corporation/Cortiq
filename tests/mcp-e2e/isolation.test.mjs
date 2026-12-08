import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skip, call, mcpCall } from './env.mjs';
import { KEYS, POISON } from './fixtures.mjs';

// Built per tool from its own inputSchema (not one fixed arg set): a schema's `required` list differs per tool
// (e.g. only cortiq_heatmap_grid needs `url`), and sending the wrong args would make a call return invalid_input —
// which would make every leak assertion below pass vacuously instead of actually checking the output.
function argsFor(tool) {
  const props = tool.inputSchema?.properties ?? {};
  const required = new Set(tool.inputSchema?.required ?? []);
  if (tool.name === 'cortiq_heatmap_grid') required.add('url'); // today's server checks this at runtime, not in the schema
  // Only send since/limit when the tool's own schema actually declares them — validateInput rejects any
  // argument not in schema.properties (e.g. cortiq_list_sites takes none at all), so a fixed arg set would
  // make those tools fail invalid_input instead of exercising the leak assertions below.
  const args = {};
  if ('since' in props) args.since = '2000-01-01';
  if ('limit' in props) args.limit = 50;
  for (const key of required) {
    if (key in args) continue;
    args[key] = props[key]?.type === 'string' ? '/pricing' : 1;
  }
  return args;
}

test('tools/list answers for a valid key', { skip }, async () => {
  const r = await mcpCall(KEYS.A1_READ, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(r.status, 200);
  assert.ok(r.json.result.tools.length >= 21);
});

test("A1's key never sees B1 data in any tool", { skip }, async () => {
  const list = await mcpCall(KEYS.A1_READ, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  for (const t of list.json.result.tools) {
    const r = await call(KEYS.A1_READ, t.name, argsFor(t));
    assert.ok(r.json?.result, `${t.name} did not return a result — args rejected? ${r.text.slice(0, 200)}`);
    assert.ok(!r.text.includes('MARKER-B'), `${t.name} leaked site B`);
    assert.ok(!r.text.includes('a2-only'), `${t.name} leaked site A2`);
  }
});

test('no tool output contains poison markers', { skip }, async () => {
  const list = await mcpCall(KEYS.A1_READ, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  for (const t of list.json.result.tools) {
    const r = await call(KEYS.A1_READ, t.name, argsFor(t));
    assert.ok(r.json?.result, `${t.name} did not return a result — args rejected? ${r.text.slice(0, 200)}`);
    for (const p of POISON) assert.ok(!r.text.includes(p), `${t.name} output contains ${p}`);
  }
});

test('passing another site_id is denied, not silently ignored', { skip }, async () => {
  const r = await call(KEYS.A1_READ, 'cortiq_top_pages', { site_id: '00000000-0000-4000-b000-0000000000b1' });
  assert.equal(r.json.error.code, -32005);
});

// M4 (final-fixes.md): the leak sweeps above pass vacuously if a tool returns nothing at all, so one tool per
// catalog group must show A1's own fixture rows. heatmap_data is checked here too: its tool returns only grid
// cells, so B1's row shares A1's URL with the distinctive cell (97, 13), which must never appear.
const SINCE = { since: '2000-01-01' };
function result(r, name) {
  assert.ok(r.json?.result, `${name} did not return a result: ${r.text.slice(0, 200)}`);
  return JSON.parse(r.json.result.content[0].text);
}
const POSITIVE = [
  ['Sites & Schema', 'cortiq_list_sites', {}, (o) => o.sites.length === 1 && o.sites[0].domain === 'a1.example.test'],
  ['Traffic Baseline', 'cortiq_top_pages', SINCE, (o) => o.pages.some((p) => p.url === '/pricing' && p.pageviews >= 1)],
  ['Engagement & Behavior', 'cortiq_heatmap_grid', { ...SINCE, url: 'https://a1.example.test/pricing' },
    (o) => o.grid.some((c) => c.vx_pct === 10 && c.vy_pct === 20) && !o.grid.some((c) => c.vx_pct === 97 && c.vy_pct === 13)],
  ['Forms & Funnels', 'cortiq_form_analytics', SINCE, (o) => o.forms.some((f) => f.form_id === 'a1-contact' && f.starts >= 1)],
  ['AI-Native', 'cortiq_ai_bot_analysis', SINCE, (o) => o.bots.some((b) => b.bot_name === 'GPTBot' && b.requests >= 1)],
];
for (const [group, name, args, ok] of POSITIVE) {
  test(`${group}: ${name} returns A1's own data`, { skip }, async () => {
    const r = await call(KEYS.A1_READ, name, args);
    assert.ok(!r.text.includes('MARKER-B'), `${name} leaked site B`);
    const out = result(r, name);
    assert.ok(ok(out), `${name} did not show A1's fixture rows: ${JSON.stringify(out).slice(0, 300)}`);
  });
}
