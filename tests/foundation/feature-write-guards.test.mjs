import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');

/** Policies on a table still in force after all migrations ran in order. */
function livePolicies(table) {
  const live = new Map();
  const re = new RegExp(String.raw`(CREATE|DROP) POLICY (?:IF EXISTS )?"([^"]+)"\s+ON public\.` + table + String.raw`([\s\S]*?);`, 'g');
  for (const m of sql.matchAll(re)) {
    if (m[1] === 'DROP') live.delete(m[2]);
    else live.set(m[2], m[3]);
  }
  return live;
}

test('waitlist: a public submission can only be a new, unreviewed request', () => {
  const inserts = [...livePolicies('waitlist')].filter(([, body]) => /FOR INSERT/.test(body));
  assert.equal(inserts.length, 1);
  const [name, body] = inserts[0];
  assert.doesNotMatch(body, /WITH CHECK \(true\)/, `${name} must not accept any row`);
  for (const col of ["status = 'pending'", 'reviewed_at IS NULL', 'reviewed_by IS NULL', 'notes IS NULL']) {
    assert.ok(body.includes(col), `${name} must require ${col}`);
  }
});

test('webhook_deliveries: owners read the log, only the server writes it', () => {
  for (const [name, body] of livePolicies('webhook_deliveries')) {
    assert.match(body, /FOR SELECT/, `${name} must be read-only`);
  }
  assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.webhook_deliveries FROM anon, authenticated/);
});

test('anthropic-key: only the account owner can save or remove the key', () => {
  const src = readFileSync(new URL('../../supabase/functions/anthropic-key/index.ts', import.meta.url), 'utf8');
  assert.match(src, /action !== 'status' && companyId !== user\.id/);
});

test('GDPR.md does not list A/B test data while nothing collects it', () => {
  const gdpr = readFileSync(new URL('../../GDPR.md', import.meta.url), 'utf8');
  assert.doesNotMatch(gdpr, /A\/B test assignment/);
});
