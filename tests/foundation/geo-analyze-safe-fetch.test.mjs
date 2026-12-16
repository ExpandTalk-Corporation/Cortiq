// geo-analyze's page/robots.txt/llms.txt/llms-full.txt fetches must all go through the SSRF-safe
// safeFetch wrapper (Privacy Intelligence PR 0 final-review fix, AC28) — a bare fetch() follows
// redirects unchecked past the one-time assertSafeUrl check and has no response-size cap.
//
// Source-level check only: geo-analyze's handler also calls the real Anthropic API and runs the full
// scoring pipeline, which would need a much larger stub set to exercise end to end; that is out of
// scope for this fix. The Anthropic call itself is a fixed, trusted URL (not derived from caller input)
// and is correctly left as a bare fetch — it is not part of what this check guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the page/robots.txt/llms.txt/llms-full.txt fetches use safeFetch, not a bare fetch, on user-derived URLs', () => {
  const src = readFileSync(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), 'utf8');

  assert.ok(src.includes("import { safeFetch } from '../_shared/safe-fetch.ts'"));

  // Bare fetch( of the caller-derived target URL or an origin-derived path must be gone...
  assert.ok(!src.includes('fetch(targetUrl'), 'no bare fetch( left on targetUrl');
  assert.ok(!src.includes('fetch(`${origin}'), 'no bare fetch( left on an origin-derived URL');

  // ...replaced by safeFetch, for all four of the page, robots.txt, llms.txt and llms-full.txt fetches.
  assert.ok(src.includes('safeFetch(targetUrl'), 'the main page uses safeFetch');
  assert.match(src, /safeFetch\(`\$\{origin\}\/robots\.txt`/, 'robots.txt uses safeFetch');
  assert.match(src, /safeFetch\(`\$\{origin\}\/llms\.txt`/, 'llms.txt uses safeFetch');
  assert.match(src, /safeFetch\(`\$\{origin\}\/llms-full\.txt`/, 'llms-full.txt uses safeFetch');
});
