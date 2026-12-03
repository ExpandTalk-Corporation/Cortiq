// cookie-scanner labels cookies from the shared cookie registry (spec 2026-12-02 §6.2), not its own list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SITE = '11111111-1111-4111-8111-111111111111';
const HTML = '<html><head><link href="/wp-content/x.css"><script>gtag("config","G-TEST")</script></head></html>';

async function scan(html = HTML) {
  const d = mockDatabase((op) => {
    if (op.table === 'sites' && op.type === 'select') return { data: { domain: 'shop.example' }, error: null };
    return { data: op.type === 'select' ? null : { id: 'row-1' }, error: null };
  });
  const fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  const handler = loadEdge('cookie-scanner', d.client, { fetch });
  const res = await handler(new Request('https://fn.test/', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
    body: JSON.stringify({ site_id: SITE, url: 'https://shop.example/' }),
  }));
  assert.equal(res.status, 200);
  const rows = d.calls.find((c) => c.table === 'detected_cookies' && c.type === 'upsert').payload;
  return Object.fromEntries(rows.map((r) => [r.cookie_name, r]));
}

test('known cookies get the registry category and the vendor name as provider', async () => {
  const rows = await scan();
  assert.equal(rows._ga.cookie_category, 'analytics');
  assert.equal(rows._ga.cookie_provider, 'Google Analytics 4');
  assert.equal(rows._ga.cookie_purpose, 'Distinguishes users');
  assert.equal(rows.PHPSESSID.cookie_category, 'necessary');
  assert.equal(rows.PHPSESSID.cookie_provider, 'PHP');
});

test('the source no longer keeps its own cookie list', () => {
  const src = readFileSync(new URL('../../supabase/functions/cookie-scanner/index.ts', import.meta.url), 'utf8');
  assert.equal(src.includes('COOKIE_DATABASE'), false);
  assert.ok(src.includes('cookieEntry('));
  const vendors = readFileSync(new URL('../../supabase/functions/_shared/tracking-vendors.ts', import.meta.url), 'utf8');
  assert.equal(vendors.includes('FALLBACK_COOKIES'), false);
});

test('minor 3: the CortIQ consent cookie is necessary, the heatmap session cookie stays analytics', async () => {
  const rows = await scan('<html><head><script>new HeatmapAnalytics({})</script></head></html>');
  assert.equal(rows.heatmap_consent.cookie_category, 'necessary');
  assert.match(rows.heatmap_consent.cookie_purpose, /consent/i);
  assert.equal(rows.heatmap_session.cookie_category, 'analytics');
});
