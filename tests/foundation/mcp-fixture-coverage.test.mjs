// M4 (final-fixes.md): the E2E isolation sweep only proves something for tables that actually hold another site's
// data. Every table a catalog tool reads (CATALOG[].tables) must have a B1 (other owner) row in the synthetic
// fixture carrying the leak marker in a field the tool returns. heatmap_data is the one exception: its tool returns
// only integer grid cells, so its B1 row carries a distinctive cell (97, 13) instead, checked in E2E.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalog = readFileSync('supabase/functions/_shared/mcp/catalog.ts', 'utf8');
const fixture = readFileSync('supabase/tests/fixtures/mcp-synthetic.sql', 'utf8');

// B1 is identified by its site id, or by its tracking session uuid / ai agent session uuid for tables keyed by session.
const B1_REFS = ['00000000-0000-4000-b000-0000000000b1', '00000000-0000-4000-d000-000000000003', '00000000-0000-4000-e000-000000000003'];
const MARKER = { heatmap_data: '97, 13' };

function catalogTables() {
  const tables = new Set();
  for (const m of catalog.matchAll(/tables:\s*\[([^\]]*)\]/g)) for (const t of m[1].matchAll(/'([a-z_]+)'/g)) tables.add(t[1]);
  return [...tables];
}

function insertStatements(table) {
  const re = new RegExp(`INSERT INTO public\\.${table}\\b[\\s\\S]*?;\\s*$`, 'gm');
  return [...fixture.matchAll(re)].map((m) => m[0]);
}

test('catalog lists the tables its tools read', () => {
  const tables = catalogTables();
  assert.ok(tables.length >= 14, `parsed ${tables.length} tables`);
  assert.ok(tables.includes('page_views') && tables.includes('ai_agent_sessions'));
});

for (const table of catalogTables()) {
  test(`fixture has an other-site (B1) row with the leak marker in ${table}`, () => {
    const marker = MARKER[table] ?? 'MARKER-B';
    const rows = insertStatements(table).flatMap((s) => s.split('\n'));
    const hit = rows.some((line) => line.includes(marker) && B1_REFS.some((ref) => line.includes(ref)));
    assert.ok(hit, `no B1 row with ${marker} in public.${table}`);
  });
}
