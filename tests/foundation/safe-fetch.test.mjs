import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeFetch } from '../../supabase/functions/_shared/safe-fetch.ts';

const pub = async () => ['93.184.215.14'];
const reply = (status, body = '', headers = {}) => new Response(body, { status, headers });

test('follows redirects hop by hop and checks every hop', async () => {
  const fetchImpl = async (u) => (u === 'https://a.example/' ? reply(302, '', { location: 'http://169.254.169.254/latest' }) : reply(200, 'ok'));
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl, resolve: pub }), /Blocked host/);
});

test('a redirect to a name that resolves privately is blocked', async () => {
  const resolve = async (h) => (h === 'internal.example' ? ['10.0.0.2'] : ['93.184.215.14']);
  const fetchImpl = async (u) => (u.startsWith('https://a.example') ? reply(301, '', { location: 'https://internal.example/' }) : reply(200));
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl, resolve }), /resolved to private/);
});

test('rebinding between check and response discards the response', async () => {
  let n = 0;
  const resolve = async (_h, t) => (t === 'A' ? (n++ === 0 ? ['93.184.215.14'] : ['127.0.0.1']) : []);
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl: async () => reply(200, 'secret'), resolve }), /re-resolved to private/);
});

test('body is capped while streaming and marked truncated', async () => {
  const big = 'x'.repeat(50_000);
  const r = await safeFetch('https://a.example/', { fetchImpl: async () => reply(200, big), resolve: pub, maxBytes: 1000 });
  assert.equal(r.body.length, 1000);
  assert.equal(r.truncated, true);
});

test('too many redirects', async () => {
  const fetchImpl = async (u) => reply(302, '', { location: u + 'x' });
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl, resolve: pub, maxHops: 3 }), /Too many redirects/);
});

test('hopHeaders is opt-in: hops carry header names and server only when asked', async () => {
  const fetchImpl = async (u) => (u === 'https://a.example/x'
    ? reply(301, '', { location: 'https://www.a.example/', server: 'nginx' })
    : reply(200, 'ok', { server: 'Apache', 'Strict-Transport-Security': 'max-age=1' }));
  const plain = await safeFetch('https://a.example/x', { fetchImpl, resolve: pub });
  assert.deepEqual(plain.hops, [{ url: 'https://a.example/x', status: 301 }, { url: 'https://www.a.example/', status: 200 }]);
  const withHeaders = await safeFetch('https://a.example/x', { fetchImpl, resolve: pub, hopHeaders: true });
  assert.equal(withHeaders.hops[0].server, 'nginx');
  assert.ok(withHeaders.hops[0].headerNames.includes('location'));
  assert.equal(withHeaders.hops[1].server, 'Apache');
  assert.ok(withHeaders.hops[1].headerNames.includes('strict-transport-security'));
});
