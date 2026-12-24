// The per-request credential for MCP and public-api reads (plan 1b).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { MCP_TOKEN_TTL_S, mintClient, signMcpToken } from '../../supabase/functions/_shared/mcp/mint.ts';

const SECRET = 'local-test-secret-0123456789-0123456789';
const CLAIMS = { sub: 'owner-1', site: 'site-1', keyId: 'key-1' };
const part = (token, i) => JSON.parse(Buffer.from(token.split('.')[i], 'base64url'));

test('a token is HS256, lives 60 seconds and carries exactly the site, the key and the owner', async () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const token = await signMcpToken(SECRET, CLAIMS, now);
  const [h, p, sig] = token.split('.');
  assert.equal(sig, createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url'));
  assert.notEqual(sig, createHmac('sha256', 'another').update(`${h}.${p}`).digest('base64url'));
  assert.deepEqual(part(token, 0), { alg: 'HS256', typ: 'JWT' });
  const { jti, ...rest } = part(token, 1);
  const iat = now.getTime() / 1000;
  assert.deepEqual(rest, { role: 'authenticated', aud: 'authenticated', iss: 'cortiq-mcp', sub: 'owner-1',
    cortiq_site: 'site-1', cortiq_principal: 'key-1', iat, exp: iat + 60 });
  assert.match(jti, /^[0-9a-f-]{36}$/);
  assert.equal(MCP_TOKEN_TTL_S, 60);
});

test('incomplete claims never become a token', async () => {
  for (const c of [{ ...CLAIMS, sub: '' }, { ...CLAIMS, site: '' }, { ...CLAIMS, keyId: '' }]) await assert.rejects(signMcpToken(SECRET, c));
  await assert.rejects(signMcpToken('', CLAIMS));
});

function setup({ subject = { data: 'owner-1', error: null }, seen = { data: [{ id: 'site-1' }], error: null }, secret = SECRET, throws = false } = {}) {
  const made = [], asked = [];
  const o = {
    service: { rpc: async (name, args) => { asked.push([name, args]); return subject; }, from() { throw new Error('the service role must not read'); } },
    secret, url: 'https://db.test', anonKey: 'anon',
    create: (url, key, options) => {
      made.push({ url, key, options });
      if (throws) throw new Error(`boom ${options.global.headers.Authorization}`);
      return { from: (table) => ({ select: (cols) => ({ limit: async () => { asked.push([table, cols]); return seen; } }) }) };
    },
  };
  return { made, asked, run: () => mintClient(o, 'key-1', 'site-1') };
}

test('the client uses the anon key and the token, after the owner was looked up and the claim was proven', async () => {
  const s = setup();
  assert.ok((await s.run()).client);
  assert.deepEqual(s.asked, [['mcp_mint_subject', { p_key_id: 'key-1', p_site_id: 'site-1' }], ['sites', 'id']]);
  assert.equal(s.made[0].key, 'anon');
  assert.equal(part(s.made[0].options.global.headers.Authorization.slice(7), 1).cortiq_site, 'site-1');
});

test('refused or unavailable: no client, and the token is in no result', async () => {
  const cases = [
    [{ subject: { data: null, error: null } }, 'mint_refused'],
    [{ subject: { data: null, error: { message: 'x' } } }, 'mint_unavailable'],
    [{ secret: null }, 'mint_unavailable'],
    [{ secret: '' }, 'mint_unavailable'],
    [{ seen: { data: [], error: null } }, 'mint_refused'],
    // The claim policies are missing: the owner's other site is visible too.
    [{ seen: { data: [{ id: 'site-1' }, { id: 'site-2' }], error: null } }, 'mint_refused'],
    [{ seen: { data: [{ id: 'site-2' }], error: null } }, 'mint_refused'],
    [{ seen: { data: null, error: { message: 'JWSError' } } }, 'mint_unavailable'],
    [{ throws: true }, 'mint_unavailable'],
  ];
  for (const [opts, error] of cases) {
    const s = setup(opts);
    const r = await s.run();
    assert.deepEqual(r, { error }, JSON.stringify(opts));
  }
});
