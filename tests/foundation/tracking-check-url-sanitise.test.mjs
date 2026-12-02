import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSanitiser } from '../../supabase/functions/_shared/tracking-check/url-sanitise.js';
import { TRACKING_TEST_VALUES } from '../../supabase/functions/_shared/tracking-check/types.ts';
import { vendorForUrl } from '../../supabase/functions/_shared/tracking-vendors.ts';

const { sanitiseUrl, sanitiseText, containsEmail } = makeSanitiser();

test('masks query values, keeps names and order', () => {
  assert.equal(sanitiseUrl('https://a.example/p?cid=123.456&uid=abc'), 'https://a.example/p?cid=~&uid=~');
});

test('keeps consent and tag-id values the assessors read', () => {
  const u = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G100&gcd=13l3l3l3l1&npa=1&en=page_view&cid=1.2';
  assert.equal(sanitiseUrl(u), 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G100&gcd=13l3l3l3l1&npa=1&en=page_view&cid=~');
});

test('masks id/tid values that are not tag ids', () => {
  assert.equal(sanitiseUrl('https://shop.example/x?id=987654'), 'https://shop.example/x?id=~');
});

test('vendor matching survives sanitisation', () => {
  for (const u of ['https://www.googletagmanager.com/gtag/js?id=G-ABC123XYZ&l=dataLayer',
    'https://www.googletagmanager.com/gtag/js?id=AW-123456789', 'https://x.example/g/collect?tid=G-ABC123XYZ&cid=1']) {
    assert.equal(vendorForUrl(sanitiseUrl(u))?.id, vendorForUrl(u)?.id, u);
  }
});

test('emails become ~email in values and path; identifiers become :id', () => {
  assert.equal(sanitiseUrl('https://a.example/u/anna%40example.se/order/123456789?dl=https%3A%2F%2Fs.example%2F%3Fe%3Danna%2540example.se'),
    'https://a.example/u/~email/order/:id?dl=~email');
  assert.equal(sanitiseUrl('https://a.example/r/550e8400-e29b-41d4-a716-446655440000'), 'https://a.example/r/:id');
});

test('signed-URL credentials and file names are not emails', () => {
  assert.equal(sanitiseUrl('https://b.s3.amazonaws.com/a.pdf?X-Amz-Credential=ops%40example.com%2Fx'), 'https://b.s3.amazonaws.com/a.pdf?X-Amz-Credential=~');
  assert.equal(sanitiseUrl('https://a.example/img/logo@2x.png'), 'https://a.example/img/logo@2x.png');
});

test('our own synthetic test values survive (redirect parameter check)', () => {
  const q = new URLSearchParams(TRACKING_TEST_VALUES).toString();
  assert.equal(sanitiseUrl(`https://a.example/?${q}`), `https://a.example/?${q}`); // '*' is unescaped by both encoders
});

test('drops fragment, userinfo and non-http schemes', () => {
  assert.equal(sanitiseUrl('https://u:p@a.example/x#token=abc'), 'https://a.example/x');
  assert.equal(sanitiseUrl('data:text/html,<b>x</b>'), 'data:');
});

test('sanitiseText rewrites URLs and bare emails inside free text', () => {
  assert.equal(sanitiseText('net::ERR at https://a.example/p?t=secret for anna@example.se'), 'net::ERR at https://a.example/p?t=~ for ~email');
});

test('containsEmail keeps the existing rules', () => {
  assert.equal(containsEmail('anna%40example.se'), true);
  assert.equal(containsEmail('https://key@o123.ingest.sentry.io/1'), false);
  assert.equal(containsEmail('123-compute@developer.gserviceaccount.com'), false);
});

test('makeSanitiser is self-contained (serialisable into the probe)', () => {
  const rebuilt = new Function(`return (${makeSanitiser.toString()})`)()();
  assert.equal(rebuilt.sanitiseUrl('https://a.example/?x=1'), 'https://a.example/?x=~');
});

test('TEST map equals TRACKING_TEST_VALUES', () => {
  const src = makeSanitiser.toString();
  for (const [k, v] of Object.entries(TRACKING_TEST_VALUES)) assert.ok(src.includes(`${k}: '${v}'`), k);
});
