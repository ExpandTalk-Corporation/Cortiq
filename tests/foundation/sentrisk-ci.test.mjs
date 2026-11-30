// sentrisk-ci: SentriSK sees the prerendered marketing pages, and every suggestion is queued.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { renderPages, PAGES_FILE } from '../../scripts/gen-sentrisk-pages.mjs';
import { MARKETING_ROUTES } from '../../src/marketing-routes.ts';
import { createSentriskHandler } from '../../supabase/functions/sentrisk-ci/vendor/site-adapter/mod.js';
import { marketingStorage } from '../../supabase/functions/sentrisk-ci/storage.ts';

const KEY = 'sk_ci_test';
const call = async (handler, path, init = {}) => {
  const res = await handler(new Request(`https://x.supabase.co/functions/v1/sentrisk-ci${path}`, {
    ...init, headers: { 'x-sentrisk-ci-key': KEY, 'content-type': 'application/json', ...(init.headers ?? {}) },
  }));
  return { status: res.status, body: await res.json() };
};
const setup = () => {
  const queued = [];
  const proposals = { async insert(p) { queued.push(p); return `p${queued.length}`; } };
  return { queued, handler: createSentriskHandler({ key: KEY, storage: marketingStorage(proposals), platform: 'vite-react' }) };
};

test('pages.ts is generated from marketing-routes.ts', () => {
  assert.equal(readFileSync(PAGES_FILE, 'utf8').replace(/\r\n/g, '\n'), renderPages());
});

test('vendored mod.js matches the sha-256 in its README', () => {
  const dir = new URL('../../supabase/functions/sentrisk-ci/vendor/site-adapter/', import.meta.url);
  const want = readFileSync(new URL('README.md', dir), 'utf8').match(/sha-256: ([0-9a-f]{64})/)[1];
  assert.equal(createHash('sha256').update(readFileSync(new URL('mod.js', dir))).digest('hex'), want);
});

test('lists every marketing page with its title and description', async () => {
  const { handler } = setup();
  const { status, body } = await call(handler, `/ci/posts?per_page=50`);
  assert.equal(status, 200);
  assert.equal(body.posts.length, MARKETING_ROUTES.length);
  const home = body.posts.find((p) => p.url === 'https://cortiq.se/');
  assert.equal(home.seo_title, MARKETING_ROUTES[0].title);
  assert.equal(home.meta_description, MARKETING_ROUTES[0].description);
});

test('a suggestion is queued, never written', async () => {
  const { handler, queued } = setup();
  const route = MARKETING_ROUTES[1];
  const { status, body } = await call(handler, `/ci/patch/${encodeURIComponent(`en:${route.path}`)}`, {
    method: 'POST', body: JSON.stringify({ meta_description: 'New text', expected: { meta_description: route.description } }),
  });
  assert.equal(status, 202, JSON.stringify(body));
  assert.equal(body.queued, true);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].fields.meta_description, 'New text');
});

test('a stale suggestion gives 409 and queues nothing', async () => {
  const { handler, queued } = setup();
  const route = MARKETING_ROUTES[1];
  const { status } = await call(handler, `/ci/patch/${encodeURIComponent(`en:${route.path}`)}`, {
    method: 'POST', body: JSON.stringify({ seo_title: 'X', expected: { seo_title: 'something older' } }),
  });
  assert.equal(status, 409);
  assert.equal(queued.length, 0);
});

test('a wrong key is rejected', async () => {
  const { handler } = setup();
  const { status } = await call(handler, '/ci/posts', { headers: { 'x-sentrisk-ci-key': 'nope' } });
  assert.equal(status, 401);
});
