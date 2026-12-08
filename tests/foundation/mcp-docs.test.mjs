// tests/foundation/mcp-docs.test.mjs
// The MCP tool list in SKILL.md and src/lib/mcp-tools.generated.ts are generated from the catalog
// (supabase/functions/_shared/mcp/catalog.ts) by scripts/gen-mcp-docs.mjs. This test fails on drift
// and makes sure the disabled SQL tool and unsourced pricing never come back into the docs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { MCP_TOOL_COUNT, MCP_TOOL_GROUPS } from '../../src/lib/mcp-tools.generated.ts';

test('generated docs are in sync', () => {
  execFileSync(process.execPath, ['scripts/gen-mcp-docs.mjs', '--check'], { stdio: 'pipe' });
});

test('dashboard list matches the catalog', () => {
  // Both sides filtered to status === 'live': the CATALOG can carry 'beta' tools that the generated docs and
  // dashboard list intentionally omit, and an unfiltered right-hand side would break on the first one.
  const liveNames = CATALOG.filter((t) => t.status === 'live').map((t) => t.name).sort();
  assert.equal(MCP_TOOL_COUNT, liveNames.length);
  assert.deepEqual(MCP_TOOL_GROUPS.flatMap((g) => g.tools.map((t) => t.name)).sort(), liveNames);
});

test('no SQL execution or unsourced pricing is advertised', () => {
  const skill = readFileSync(new URL('../../SKILL.md', import.meta.url), 'utf8');
  assert.ok(!/execute_query/.test(skill));
  assert.ok(!/\$\d|€\d|\d+\s?kr\b/i.test(skill));
});
