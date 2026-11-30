// tests/foundation/funnel-engine.test.mjs
// Funnel engine: session_events, funnel_daily, report RPCs (docs/superpowers/plans/2026-11-29-funnel-engine.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('PostgreSQL: session_events storage, funnels, daily aggregates and report RPCs', async () => {
  const db = new PGlite();
  const sql = read('./funnel-engine.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
});
