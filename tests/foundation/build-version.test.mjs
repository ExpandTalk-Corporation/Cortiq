// An open dashboard tab compares its entry bundle with the one the server now serves and offers a reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { entryBundle, isNewBuild } from '../../src/lib/buildVersion.ts';

test('entryBundle: reads the Vite entry from HTML or a script src list', () => {
  assert.equal(entryBundle('<script type="module" crossorigin src="/assets/index-jkfAOUmN.js"></script>'), 'index-jkfAOUmN.js');
  assert.equal(entryBundle('https://cortiq.se/assets/index-Ab_9-x.js https://cortiq.se/cortiq.js'), 'index-Ab_9-x.js');
  assert.equal(entryBundle('<script type="module" src="/src/main.tsx"></script>'), null, 'dev server');
  assert.equal(entryBundle('<script src="/assets/AIVisibilityTab-DIiTtXHT.js"></script>'), null, 'a lazy chunk is not the entry');
});

test('isNewBuild: only when both builds are known and differ', () => {
  assert.equal(isNewBuild('index-a.js', 'index-b.js'), true);
  assert.equal(isNewBuild('index-a.js', 'index-a.js'), false);
  assert.equal(isNewBuild('index-a.js', null), false);
  assert.equal(isNewBuild(null, 'index-b.js'), false);
});

test('version check: one request per 10 minutes at most, same origin, no cache', () => {
  const src = readFileSync(new URL('../../src/hooks/useNewVersionNotice.ts', import.meta.url), 'utf8');
  assert.match(src, /CHECK_INTERVAL_MS = 10 \* 60 \* 1000/);
  assert.match(src, /fetch\('\/', \{ cache: 'no-store', credentials: 'omit' \}\)/);
});
