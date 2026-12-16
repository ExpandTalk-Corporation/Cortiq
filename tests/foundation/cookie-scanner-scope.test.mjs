// cookie-scanner may only scan sites the caller owns, and only fetch URLs on that site's own domain
// (Privacy Intelligence PR 0 final-review fix: AC28 + cross-tenant write). Modelled on
// form-detector-scope.test.mjs: handler-level via the shared edge-harness mocks, same shape of cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SITE_1 = '11111111-1111-4111-8111-111111111111';
const SITE_2 = '22222222-2222-4222-8222-222222222222';

function setup({ domain = 'shop.example', fetch } = {}) {
  const d = mockDatabase((op) => {
    if (op.table === 'sites' && op.type === 'select') {
      const id = op.filters.find(([k]) => k === 'id')?.[1];
      if (id === SITE_1) return { data: { domain }, error: null };
      return { data: null, error: null };
    }
    return { data: op.type === 'select' ? null : { id: 'row-1' }, error: null };
  });
  const fetches = [];
  const defaultFetch = async (url) => { fetches.push(String(url)); return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }); };
  const handler = loadEdge('cookie-scanner', d.client, { fetch: fetch ? (url, init) => { fetches.push(String(url)); return fetch(url, init); } : defaultFetch });
  return { handler, d, fetches };
}

const req = (body, { auth = true } = {}) => new Request('https://fn.test/', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer t' } : {}) },
  body: JSON.stringify(body),
});

test('a request with no Authorization header is a 401, no outbound fetch', async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ site_id: SITE_1, url: 'https://shop.example/' }, { auth: false }));
  assert.equal(res.status, 401);
  assert.equal(fetches.length, 0);
});

test('a site id that does not resolve is a 404 with no outbound fetch', async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ site_id: SITE_2, url: 'https://other.example/' }));
  assert.equal(res.status, 404);
  assert.equal(fetches.length, 0);
});

test("a URL off the site's own domain is a 400 with no outbound fetch", async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ site_id: SITE_1, url: 'https://other.example/' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "URL must be on the site's own domain");
  assert.equal(fetches.length, 0);
});

test("a redirect chain that leaves the site's own domain is rejected, its body never used", async () => {
  // safeFetch (untouched here) follows the redirect itself and does its own per-hop SSRF check, so the
  // off-domain host is still reached once; cookie-scanner's own gate only sees the final URL afterwards
  // and must still refuse to use what came back — same reasoning as form-detector.
  const fetch = async (url) => {
    const u = String(url);
    if (u === 'https://shop.example/page') return new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
    return new Response('<html>stolen</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const { handler, fetches } = setup({ fetch });
  const res = await handler(req({ site_id: SITE_1, url: 'https://shop.example/page' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "URL must be on the site's own domain");
  assert.ok(fetches.includes('https://evil.test/'), 'safeFetch itself does follow the hop');
});

test("a URL on the site's own domain is scanned normally", async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ site_id: SITE_1, url: 'https://www.shop.example/contact' }));
  assert.equal(res.status, 200);
  assert.deepEqual(fetches, ['https://www.shop.example/contact']);
});

test('a fetch/SSRF failure never echoes the raw error message to the caller', async () => {
  const fetch = async () => { throw new Error('Blocked host (super secret internal detail)'); };
  const { handler } = setup({ fetch });
  const res = await handler(req({ site_id: SITE_1, url: 'https://shop.example/page' }));
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, 'Could not fetch page HTML');
  assert.ok(!JSON.stringify(body).includes('secret internal detail'));
});

test('no bare fetch( call remains on the user-supplied URL — safeFetch is used instead', () => {
  const src = readFileSync(new URL('../../supabase/functions/cookie-scanner/index.ts', import.meta.url), 'utf8');
  assert.equal(/\bfetch\(/.test(src), false, 'cookie-scanner should have no bare fetch( call left at all');
  assert.ok(src.includes("import { safeFetch } from \"../_shared/safe-fetch.ts\""));
  assert.ok(src.includes('safeFetch(url'));
});
