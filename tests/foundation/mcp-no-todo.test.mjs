// The isolation suite is the gate for external customers (spec §11): no test in it may stay todo/skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { SKIP_REASON } from '../../tests/mcp-e2e/env.mjs';

const dirs = ['tests/mcp-e2e', 'supabase/tests/database'];
// `todo_start(` is pgTAP's "mark every following test todo until todo_end()" call — the plain `todo` forms above
// do not catch it. The one allowed skip reason comes from env.mjs itself (SKIP_REASON), not a hardcoded guess, so
// this test cannot drift from what the "no local stack" guard actually says.
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const forbidden = new RegExp(`\\btodo\\s*:|\\.todo\\(|SELECT\\s+todo\\(|todo_start\\(|\\bskip\\s*:\\s*'(?!${escapeRe(SKIP_REASON)})`, 'i');
test('MCP security suites have no todo or skipped tests', () => {
  for (const d of dirs) for (const f of readdirSync(d)) {
    if (!/^(mcp|isolation|auth|rate-limit)/.test(f)) continue;
    const s = readFileSync(`${d}/${f}`, 'utf8');
    assert.ok(!forbidden.test(s), `${d}/${f}`);
  }
});
