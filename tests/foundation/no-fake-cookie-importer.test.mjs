import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

test('the fake cookie-importer function and every call to it are gone (AC16)', () => {
  assert.equal(existsSync(new URL('../../supabase/functions/cookie-importer', import.meta.url)), false);
  const hits = execSync('git grep -n "cookie-importer" -- src supabase/functions supabase/config.toml || true', { encoding: 'utf8' }).trim();
  assert.equal(hits, '');
  assert.doesNotMatch(readFileSync(new URL('../../src/components/gdpr/GDPRSettings.tsx', import.meta.url), 'utf8'), /importExternalCookies/);
});
