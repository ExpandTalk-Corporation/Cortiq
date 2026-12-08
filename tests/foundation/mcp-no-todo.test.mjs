// The isolation suite is the gate for external customers (spec §11): no test in it may stay todo/skip.
// I2 (final-fixes.md): every *.test.mjs in tests/mcp-e2e and every *.test.sql in supabase/tests/database is
// scanned (not a file-name prefix), and every skip/todo form is forbidden. The one permitted skip is the
// `{ skip }` shorthand bound to env.mjs's export, which is a reason string only when no local stack is
// configured — and in CI env.mjs throws instead (I1), so it can never skip there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dirs = ['tests/mcp-e2e', 'supabase/tests/database'];
const SUITE = /\.test\.(mjs|sql)$/;

const FORBIDDEN = [
  /\.(skip|todo|only)\s*\(/,                   // test.skip( / it.todo( / describe.only( / t.skip(
  /\b(skip|todo)\s*:/,                         // { skip: anything } / { todo: anything }, any quote style or value
  /\b(skip|todo|todo_start)\s*\(/i,            // pgTAP skip() / todo() / todo_start(), however it is called
  /\b(const|let|var)\s+(skip|todo)\b/,         // a local `skip`/`todo` shadowing the env.mjs one
  /[{,]\s*todo\s*[,}]/,                        // { todo } shorthand
];
// `skip` imported from './env.mjs' under its own name (not `x as skip`, not `skip as x`).
const ENV_SKIP_IMPORT = /import\s*\{(?:[^}]*,)?\s*skip\s*(?:,[^}]*)?\}\s*from\s*'\.\/env\.mjs'/;
const SKIP_SHORTHAND = /[{,]\s*skip\s*[,}]/;

function violations(source) {
  const found = FORBIDDEN.filter((re) => re.test(source)).map(String);
  // Strip the env.mjs import itself, so its `{ skip }` braces are not counted as a use.
  const body = source.replace(ENV_SKIP_IMPORT, '');
  if (SKIP_SHORTHAND.test(body) && !ENV_SKIP_IMPORT.test(source)) found.push('{ skip } not bound to ./env.mjs');
  return found;
}

test('MCP security suites have no todo or skipped tests', () => {
  let scanned = 0;
  for (const d of dirs) for (const f of readdirSync(d)) {
    if (!SUITE.test(f)) continue;
    scanned++;
    assert.deepEqual(violations(readFileSync(`${d}/${f}`, 'utf8')), [], `${d}/${f}`);
  }
  assert.ok(scanned >= 8, `expected the MCP suites to be scanned, got ${scanned}`);
});

// Self-test: each forbidden form is caught, the allowed form passes, so the regexes cannot regress unnoticed.
const IMPORT = "import { skip, call } from './env.mjs';\n";
const caught = [
  "test.skip('x', () => {});",
  "it.todo('x');",
  "describe.only('x', () => {});",
  "test('x', (t) => { t.skip(); });",
  "test('x', { skip: true }, () => {});",
  "test('x', { skip: SOMETHING }, () => {});",
  `test('x', { skip: "reason" }, () => {});`,
  "test('x', { skip: `reason` }, () => {});",
  "test('x', { skip: 'local stack not running (set MCP_E2E_API_URL)' }, () => {});",
  "test('x', { todo: true }, () => {});",
  "test('x', { todo }, () => {});",
  IMPORT + "const skip = true;\ntest('x', { skip }, () => {});",
  "let todo = 'later';",
  "SELECT todo('later', 1);",
  "SELECT skip('no stack', 2);",
  "SELECT * FROM skip(1);",
  "SELECT todo_start('later');",
  "test('x', { skip }, () => {});",                                       // shorthand without the env.mjs import
  "import { E2E as skip } from './env.mjs';\ntest('x', { skip }, () => {});", // aliased into `skip`
  "import { skip } from './other.mjs';\ntest('x', { skip }, () => {});",
];
const allowed = [
  IMPORT + "test('x', { skip }, async () => {});",
  "import { E2E, skip, sql } from './env.mjs';\ntest('x', { skip }, async () => {});",
  "SELECT plan(3);\nSELECT ok(true, 'fine');\nSELECT * FROM finish();",
];
test('no-todo self-test: each forbidden form is caught', () => {
  for (const s of caught) assert.notDeepEqual(violations(s), [], s);
});
test('no-todo self-test: the env.mjs { skip } shorthand passes', () => {
  for (const s of allowed) assert.deepEqual(violations(s), [], s);
});
