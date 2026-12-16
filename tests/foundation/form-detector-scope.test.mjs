// form-detector may only fetch URLs on the customer's own site domain (Privacy Intelligence PR 0, Task 6).
// sameRegistrableDomain is the gate; the edge-harness cases confirm it is actually wired into form-detector
// before any outbound fetch, and that a redirect which leaves the site's domain is caught too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameRegistrableDomain } from '../../supabase/functions/_shared/registrable-domain.ts';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

test('own domain, www and subdomains match; others do not', () => {
  assert.equal(sameRegistrableDomain('shop.example', 'https://www.shop.example/contact'), true);
  assert.equal(sameRegistrableDomain('shop.example', 'https://blog.shop.example/'), true);
  assert.equal(sameRegistrableDomain('itsäkerhet.com', 'https://www.xn--itskerhet-x2a.com/'), true);
  assert.equal(sameRegistrableDomain('shop.example', 'https://shop.example.evil.test/'), false);
  assert.equal(sameRegistrableDomain('shop.example', 'https://evilshop.example/'), false);
  assert.equal(sameRegistrableDomain('https://shop.example/', 'https://shop.example/a'), true, 'site domain stored as URL');
});

const SITE_1 = '11111111-1111-4111-8111-111111111111';
const SITE_2 = '22222222-2222-4222-8222-222222222222';

function setup({ domain = 'shop.example', fetch } = {}) {
  const d = mockDatabase((op) => {
    if (op.table === 'sites') {
      const id = op.filters.find(([k]) => k === 'id')?.[1];
      if (id === SITE_1) return { data: { domain }, error: null };
      return { data: null, error: null };
    }
    return { data: op.type === 'select' ? null : { id: 'row-1' }, error: null };
  });
  const fetches = [];
  const defaultFetch = async (url) => { fetches.push(String(url)); return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }); };
  const handler = loadEdge('form-detector', d.client, { fetch: fetch ? (url, init) => { fetches.push(String(url)); return fetch(url, init); } : defaultFetch });
  return { handler, d, fetches };
}

const req = (body) => new Request('https://fn.test/', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
  body: JSON.stringify(body),
});

test('a site id that does not resolve is a 404 with no outbound fetch', async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ siteId: SITE_2, url: 'https://other.example/' }));
  assert.equal(res.status, 404);
  assert.equal(fetches.length, 0);
});

test("a URL off the site's own domain is a 400 with no outbound fetch", async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ siteId: SITE_1, url: 'https://other.example/' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "URL must be on the site's own domain");
  assert.equal(fetches.length, 0);
});

test("a redirect chain that leaves the site's own domain is rejected, its body never used", async () => {
  // safeFetch (untouched here) follows the redirect itself and does its own per-hop SSRF check, so the
  // off-domain host is still reached once; form-detector's own gate only sees the final URL afterwards
  // and must still refuse to use what came back. See report: flagged as a concern for the PR 4 reuse.
  const fetch = async (url) => {
    const u = String(url);
    if (u === 'https://shop.example/page') return new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
    return new Response('<html>stolen</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const { handler, fetches } = setup({ fetch });
  const res = await handler(req({ siteId: SITE_1, url: 'https://shop.example/page' }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "URL must be on the site's own domain");
  assert.ok(fetches.includes('https://evil.test/'), 'safeFetch itself does follow the hop');
});

test("a URL on the site's own domain is fetched normally", async () => {
  const { handler, fetches } = setup();
  const res = await handler(req({ siteId: SITE_1, url: 'https://www.shop.example/contact' }));
  assert.equal(res.status, 200);
  assert.deepEqual(fetches, ['https://www.shop.example/contact']);
});
