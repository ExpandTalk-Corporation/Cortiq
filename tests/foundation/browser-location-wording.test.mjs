// Every comment that names where the headless browser runs must name the same place (spec 2026-12-02, PR 0 Task 8).
// BROWSERLESS_URL in production = https://production-ams.browserless.io (secret digest checked 2026-12-03).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const LOCATION = 'hosted Browserless (Browserless Inc., USA; Amsterdam region)';
const files = [
  'supabase/functions/_shared/browser-access.ts',
  'supabase/functions/tracking-check-start/index.ts',
  'supabase/functions/_shared/tracking-check/browserless.ts',
];

test('every place that names the browser location names the same one', () => {
  for (const f of files) {
    const src = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /Hetzner, Germany|Browserless \(USA\)/, f);
    assert.ok(src.includes(LOCATION), `${f} should name: ${LOCATION}`);
  }
});
