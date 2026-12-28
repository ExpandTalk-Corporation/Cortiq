// Runs a .sql fixture in a fresh PGlite instance; every `\ir <path>` line is replaced by that file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

export async function runSqlFixture(url) {
  const sql = readFileSync(url, 'utf8').replace(/^\\ir (.*?)\r?$/gm, (_, path) => readFileSync(new URL(path, url), 'utf8'));
  const db = new PGlite();
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
}
