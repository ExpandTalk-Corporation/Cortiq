// Unknown URLs must be a real 404, and every client-only route must still be served with 200.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MARKETING_ROUTES, MARKETING_REDIRECTS } from '../../src/marketing-routes.ts';
import { spaFallback } from '../../scripts/dist-site.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const htaccess = read('public/.htaccess');
const isClientRoute = spaFallback(htaccess);
const marketing = new Set(MARKETING_ROUTES.map((r) => r.path));

// Comments are removed first, so a commented-out route does not count.
const app = read('src/App.tsx').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const routes = [...app.matchAll(/<Route\b[^>]*?\bpath="([^"]+)"/g)].map((m) => m[1]);
const withSlash = (p) => (p.endsWith('/') ? p : `${p}/`);

test('App.tsx routes are all found by this test', () => {
  // A path the regex cannot read (a variable) would otherwise be skipped silently.
  const elements = app.match(/<Route\b/g).length;
  const dynamic = [...app.matchAll(/<Route\b[^>]*?\bpath=\{([^}]+)\}/g)].map((m) => m[1]);
  assert.deepEqual(dynamic, ['page.path'], 'only CONTENT_PAGES (prerendered) may use a dynamic path');
  assert.equal(routes.length + dynamic.length, elements);
});

test('every client-only route in App.tsx is in the .htaccess allow-list', () => {
  const missing = routes.filter((p) => p !== '*' && !marketing.has(withSlash(p)) && !(p in MARKETING_REDIRECTS))
    .filter((p) => {
      const url = p.replace(/:[A-Za-z]+/g, '3f2b8c1e-6d0a-4b8e-9c55-0f1e2d3c4b5a');
      return !isClientRoute(url) || !isClientRoute(`${url}/`);
    });
  assert.deepEqual(missing, [], 'Add the route to rule 5 in public/.htaccess, or a reload of it answers 404');
});

test('sign-in, OAuth callbacks, runs and shared reports keep answering 200', () => {
  for (const p of ['/auth', '/auth/gsc-callback', '/auth/google-ads-callback', '/dashboard', '/navigation', '/installation',
    '/tracking-check/new', '/tracking-check/3f2b8c1e-6d0a-4b8e-9c55-0f1e2d3c4b5a', '/tracking-check/r/aB3_-xYz09~.=', '/Dashboard']) {
    assert.ok(isClientRoute(p), p);
  }
});

test('unknown paths are not served as the app', () => {
  for (const p of ['/', '/nope', '/wp-login.php', '/dashboard/x', '/dashboards', '/x/dashboard', '/auth/other', '/auth.php',
    '/tracking-check/r/a/b', '/tracking-check/a/b', '/assets/old-chunk.js', '/v/0.0.1/cortiq.js', '/features/nope']) {
    assert.ok(!isClientRoute(p), p);
  }
});

test('the 404 rule is last and has its own page', () => {
  const rules = [...htaccess.matchAll(/^\s*RewriteRule\s+(.+?)\s*$/gm)].map((m) => m[1]);
  assert.equal(rules.at(-1), '^ - [R=404,L]');
  assert.match(htaccess, /^ErrorDocument 404 \/404\.html\s*$/m);
  assert.match(read('scripts/prerender.mjs'), /dist\/404\.html/);
});
