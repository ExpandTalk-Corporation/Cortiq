import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { EVIDENCE_TABLES } from '../../supabase/functions/_shared/retention-contract.ts';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');

/** Latest body of a function across all migrations. */
function latestFn(name) {
  const bodies = [...sql.matchAll(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(\\)[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'g'))];
  return bodies.at(-1)?.[2] ?? null;
}

/**
 * A table's own CREATE TABLE block (from `CREATE TABLE ... <table>` up to its matching closing
 * `);`), so a search for a cascade reference only looks at that table's own column definitions —
 * not the whole concatenated migration corpus, where a cascade to the same parent elsewhere (for a
 * wholly unrelated table) could otherwise falsely satisfy the check.
 */
function ownCreateTableBlock(table) {
  const m = new RegExp(`CREATE TABLE (IF NOT EXISTS )?public\\.${table}\\s*\\([\\s\\S]*?\\n\\);`).exec(sql);
  return m?.[0] ?? null;
}

test('every evidence table has a retention rule that exists in SQL', () => {
  for (const [table, r] of Object.entries(EVIDENCE_TABLES)) {
    if (r.rule === 'retention_function') {
      const body = latestFn(r.fn);
      assert.ok(body, `${table}: function ${r.fn} not found`);
      assert.match(body, new RegExp(`DELETE FROM public\\.${table}[\\s\\S]*?interval '${r.interval}'`), `${table}: no ${r.interval} delete in ${r.fn}`);
    } else {
      const block = ownCreateTableBlock(table);
      assert.ok(block, `${table}: CREATE TABLE not found`);
      assert.match(block, new RegExp(`REFERENCES public\\.${r.parent}\\(id\\) ON DELETE CASCADE`), `${table}: no cascade from ${r.parent}`);
    }
  }
});

test('every table whose name says it holds evidence or excerpts is listed', () => {
  const created = [...sql.matchAll(/CREATE TABLE (IF NOT EXISTS )?public\.(\w+)/g)].map((m) => m[2]);
  const evidence = created.filter((t) => /observation|evidence|excerpt|privacy_fact|snapshot/.test(t) || t === 'tracking_check_findings');
  for (const t of evidence) assert.ok(t in EVIDENCE_TABLES, `${t} holds evidence but has no entry in retention-contract.ts`);
});
