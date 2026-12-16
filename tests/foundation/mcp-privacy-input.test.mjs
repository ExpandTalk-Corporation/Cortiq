import { test } from 'node:test';
import assert from 'node:assert/strict';
import { urlPath, linkTarget, likePrefix, ERRORS } from '../../supabase/functions/_shared/mcp/privacy.ts';
import { validateInput } from '../../supabase/functions/_shared/mcp/input.ts';

test('urlPath keeps only a masked path', () => {
  assert.equal(urlPath('https://a.example.test/pricing?email=x%40y.z#frag'), '/pricing');
  assert.equal(urlPath('https://a.example.test/orders/123456/'), '/orders/:id');
  assert.equal(urlPath('/u/someone@example.test'), '/u/:id');
  assert.equal(urlPath('not a url at all'), '/not%20a%20url%20at%20all');
  assert.equal(urlPath(null), '/');
  assert.equal(urlPath(''), '/');
});

test('linkTarget keeps host and masked path, drops query', () => {
  assert.equal(linkTarget('partner.example.test/offer/123456?ref=abc'), 'partner.example.test/offer/:id');
  assert.equal(linkTarget('partner.example.test'), 'partner.example.test/');
  assert.equal(linkTarget(''), null);
  assert.equal(linkTarget('http://[bad'), null);
});

test('likePrefix escapes LIKE wildcards', () => {
  assert.equal(likePrefix('/a_b%c\\'), '/a\\_b\\%c\\\\%');
});

test('every error code has a generic message', () => {
  for (const [code, e] of Object.entries(ERRORS)) {
    assert.ok(e.message.length > 0 && !/column|relation|sql/i.test(e.message), code);
    assert.ok(Number.isInteger(e.http) && Number.isInteger(e.rpc), code);
  }
});

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['url'],
  properties: {
    url: { type: 'string', maxLength: 10 },
    since: { type: 'string', format: 'date' },
    limit: { type: 'integer', minimum: 1, maximum: 500 },
    device_type: { type: 'string', enum: ['desktop', 'mobile', 'tablet'] },
  },
};

test('validateInput accepts valid input and rejects the rest with a generic message', () => {
  assert.deepEqual(validateInput(SCHEMA, { url: '/x', limit: 5 }), { ok: true, value: { url: '/x', limit: 5 } });
  for (const bad of [
    null, [], { limit: 5 }, { url: '/x', extra: 1 }, { url: '/very/long/path' }, { url: '/x', limit: 0 },
    { url: '/x', limit: 1.5 }, { url: '/x', limit: '5' }, { url: '/x', since: '2026-13-01' },
    { url: '/x', since: '2026-01-01; drop' }, { url: '/x', device_type: 'tv' },
  ]) {
    const r = validateInput(SCHEMA, bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(!String(r.message).includes('drop'), 'message never echoes the value');
  }
});
