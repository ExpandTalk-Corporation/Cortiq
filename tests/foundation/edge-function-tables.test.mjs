// tests/foundation/edge-function-tables.test.mjs
// Every table an Edge Function reads or writes with `.from('<table>')` must be created by a migration.
// A write to a table no migration creates fails at runtime (PostgREST 404) and the data goes nowhere,
// which looks like a second copy of a fact but is none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

// sitekit-sync upserts Site Kit data into three tables no migration creates; the dashboard reads
// Search Console data from the gsc_* tables. sitekit-sync is out of scope for the data-truth track:
// remove these writes there, then empty this list. The test fails when an entry is no longer needed.
const PENDING_SITEKIT_SYNC = new Set([
  'search_console_data', 'analytics_daily_summary', 'pagespeed_metrics',
]);

function definedRelations() {
  const sql = walk(fileURLToPath(new URL('supabase/migrations', ROOT)))
    .filter((f) => f.endsWith('.sql')).map((f) => readFileSync(f, 'utf8')).join('\n');
  const names = new Set([...sql.matchAll(
    /create\s+(?:or\s+replace\s+)?(?:materialized\s+)?(?:table|view)\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)/gi,
  )].map((m) => m[1].toLowerCase()));
  for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:public\.)?(\w+)\s+rename\s+to\s+(\w+)/gi)) names.add(m[2].toLowerCase());
  return names;
}

function functionTables() {
  const dir = fileURLToPath(new URL('supabase/functions', ROOT));
  const out = new Map();
  for (const f of walk(dir).filter((p) => p.endsWith('.ts'))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\.from\(\s*['"](\w+)['"]\s*\)/g)) {
      if (/storage\s*$/.test(src.slice(Math.max(0, m.index - 40), m.index))) continue; // storage buckets
      if (!out.has(m[1])) out.set(m[1], new Set());
      out.get(m[1]).add(f.split(/[\\/]supabase[\\/]functions[\\/]/)[1]);
    }
  }
  return out;
}

test('every table an Edge Function uses is created by a migration', () => {
  const defined = definedRelations();
  const used = functionTables();
  assert.ok(used.size > 50, 'scanner found too few tables; the .from() pattern changed');
  const missing = [...used.keys()].filter((t) => !defined.has(t.toLowerCase()));
  const fresh = missing.filter((t) => !PENDING_SITEKIT_SYNC.has(t)).map((t) => `${t} (${[...used.get(t)].join(', ')})`);
  const fixed = [...PENDING_SITEKIT_SYNC].filter((t) => !missing.includes(t));
  assert.deepEqual(fresh, [], 'Edge Functions use tables no migration creates');
  assert.deepEqual(fixed, [], 'no longer missing: remove these from PENDING_SITEKIT_SYNC');
});
