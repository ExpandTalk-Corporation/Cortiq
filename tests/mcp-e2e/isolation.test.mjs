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
