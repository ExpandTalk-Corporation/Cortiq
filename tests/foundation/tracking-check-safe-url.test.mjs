import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeUrl, isPrivateAddress } from '../../supabase/functions/_shared/safe-url.ts';

test('blocks private, loopback, metadata and non-http targets', async () => {
  for (const url of ['http://localhost/', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://172.20.0.1/',
    'http://192.168.1.1/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://2130706433/',
    'http://100.64.0.1/', 'http://printer.local/', 'ftp://example.com/']) {
    await assert.rejects(assertSafeUrl(url, null), undefined, url);
  }
});

test('blocks public names that resolve to private addresses', async () => {
  const resolve = async (_host, type) => (type === 'A' ? ['10.0.0.5'] : []);
  await assert.rejects(assertSafeUrl('https://evil.example/', resolve), /resolved to private/);
});

test('allows public hosts and survives resolver failures', async () => {
  assert.equal((await assertSafeUrl('https://example.com/a?b=1', async () => ['93.184.215.14'])).hostname, 'example.com');
  await assertSafeUrl('https://example.com/', async () => { throw new Error('resolver unavailable'); });
});

test('isPrivateAddress handles bracketed IPv6 and public addresses', () => {
  assert.equal(isPrivateAddress('[fd00::1]'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('fcbarcelona.com'), false);
  assert.equal(isPrivateAddress('fd.example.com'), false);
});

test('blocks the extra special-purpose ranges and encodings', async () => {
  for (const url of ['http://0.0.0.0/', 'http://224.0.0.1/', 'http://255.255.255.255/', 'http://198.18.0.1/', 'http://192.0.0.8/',
    'http://240.0.0.1/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[64:ff9b::a00:1]/',
    'http://[2002:7f00:1::]/', 'http://[fec0::1]/', 'http://[ff02::1]/', 'http://localhost./', 'http://foo.localhost./',
    'http://0x7f.1/', 'http://017700000001/', 'https://user:pw@example.com/']) {
    await assert.rejects(assertSafeUrl(url, null), undefined, url);
  }
});

test('IDN hostnames are checked and returned as punycode', async () => {
  const u = await assertSafeUrl('https://itsäkerhet.com/', async () => ['93.184.215.14']);
  assert.equal(u.hostname, 'xn--itskerhet-x2a.com');
});

test('a resolver returning a mapped or NAT64 private address is blocked', async () => {
  await assert.rejects(assertSafeUrl('https://evil.example/', async (_h, t) => (t === 'AAAA' ? ['::ffff:10.0.0.1'] : [])), /resolved to private/);
  await assert.rejects(assertSafeUrl('https://evil.example/', async (_h, t) => (t === 'AAAA' ? ['64:ff9b::a9fe:a9fe'] : [])), /resolved to private/);
});

test('public IPv6 and public names stay allowed', async () => {
  assert.equal(isPrivateAddress('2606:4700::1111'), false);
  assert.equal(isPrivateAddress('[2a00:1450:4001::200e]'), false);
});
