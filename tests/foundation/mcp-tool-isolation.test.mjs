// Handlers reach data only through ScopedDb, and only the tables their catalog entry declares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';

const DIR = new URL('../../supabase/functions/_shared/mcp/tools/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.ts'));
const src = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(f, DIR), 'utf8')]));
// site-time.ts: pure day helpers for site-zone windows; its siteTimeZone() needs a client, which tools never get.
const ALLOWED_IMPORTS = new Set(['../types.ts', '../privacy.ts', '../errors.ts', '../../read-all.ts', './common.ts', '../catalog.ts', '../../site-time.ts']);

test('catalog and handlers match one to one', () => {
  assert.deepEqual(Object.keys(HANDLERS).sort(), CATALOG.map((m) => m.name).sort());
  assert.equal(CATALOG.length, 22);
  assert.ok(!CATALOG.some((m) => m.name === 'cortiq_execute_query'));
  for (const m of CATALOG) {
    assert.match(m.name, /^cortiq_[a-z0-9_]+$/);
    assert.equal(m.inputSchema.additionalProperties, false, m.name);
    assert.ok(!('site_id' in m.inputSchema.properties), m.name);
  }
});

test('tool files never touch the client directly and import only allowed modules', () => {
  for (const [f, s] of Object.entries(src)) {
    for (const bad of [/createClient/, /\bsupabase\b/, /\.rpc\(/, /\.from\(/, /Deno\.env/, /fetch\(/]) {
      assert.ok(!bad.test(s), `${f} matches ${bad}`);
    }
    // F5: catch single- AND double-quoted static imports, and reject dynamic import() outright — a
    // dynamic import would bypass this whole static check, so no "allowed" form of it exists.
    assert.ok(!/\bimport\s*\(/.test(s), `${f} uses dynamic import()`);
    for (const [, spec] of s.matchAll(/from\s+['"]([^'"]+)['"]/g)) assert.ok(ALLOWED_IMPORTS.has(spec), `${f} imports ${spec}`);
  }
});

test('each handler uses exactly the tables its catalog entry declares', () => {
  const all = Object.values(src).join('\n');
  const chunks = all.split(/(?=export const cortiq_)/).filter((c) => c.startsWith('export const cortiq_'));
  assert.equal(chunks.length, 22);
  for (const chunk of chunks) {
    const name = chunk.match(/^export const (cortiq_\w+)/)[1];
    const used = new Set([
      ...[...chunk.matchAll(/ctx\.db\.(?:select|bySessions)\('(\w+)'/g)].map((m) => m[1]),
      ...(/ctx\.db\.siteSessionIds\(/.test(chunk) ? ['tracking_sessions'] : []),
      ...(/ctx\.db\.site\(\)/.test(chunk) ? ['sites'] : []),
    ]);
    const declared = CATALOG.find((m) => m.name === name).tables;
    assert.deepEqual([...used].sort(), [...declared].sort(), name);
  }
});
