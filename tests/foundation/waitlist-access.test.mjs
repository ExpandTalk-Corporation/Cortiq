import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');

/** Policies on public.waitlist still in force after all migrations ran in order. */
function livePolicies() {
  const live = new Map();
  for (const m of sql.matchAll(/(CREATE|DROP) POLICY (?:IF EXISTS )?"([^"]+)" ON public\.waitlist([\s\S]*?);/g)) {
    if (m[1] === 'DROP') live.delete(m[2]);
    else live.set(m[2], m[3]);
  }
  return live;
}

test('waitlist: only platform admins can read or change requests', () => {
  for (const [name, body] of livePolicies()) {
    if (/FOR (SELECT|UPDATE|DELETE|ALL)/.test(body)) {
      assert.match(body, /public\.has_role\(auth\.uid\(\), 'admin'\)/, `${name} must be limited to platform admins`);
      assert.doesNotMatch(body, /organization_members/, `${name} must not grant access through organization roles`);
    }
  }
});

test('waitlist: requests are deleted after 12 months on a schedule', () => {
  assert.match(sql, /DELETE FROM public\.waitlist[\s\S]*?interval '12 months'/);
  assert.match(sql, /cron\.schedule\('waitlist-retention'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.waitlist_retention\(\) TO service_role/);
});
