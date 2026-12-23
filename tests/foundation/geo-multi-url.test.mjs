// AI Visibility site mode: pages sampled by section from the sitemap, template text and stub pages per section,
// path-dropping redirects, and a report that lists the audited URLs and never claims every page was checked.
// All sites here are synthetic (example.com / example.se).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  sectionOf, samplePages, discoverSiteUrls, runPaced, isStubPage, templateScores, dropsPath, redirectCheck,
  canonicalOrigin, htaccessRedirectRule, alternateOrigin, auditSite, siteScopeLine, siteSummary, MAX_PAGES,
  TEMPLATE_SIMILARITY, REDIRECT_HOSTING_NOTE, classifyRedirects, redirectRecommendation,
} from '../../supabase/functions/_shared/geo/site-sample.ts';
import { buildFixBrief } from '../../supabase/functions/_shared/geo/fix-brief.ts';
import { loadHandler } from './ts-handler.mjs';

const words = (n, w = 'word') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const page = (body, title = 'Page') => `<html><head><title>${title}</title></head><body>
  <nav><a href="/">Home</a> <a href="/blog/">Blog</a> shared navigation words for every page here</nav>
  <main>${body}</main><footer>Example footer text, the same on every page of the site</footer></body></html>`;
const sitemap = (urls) => `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
const index = (maps) => `<?xml version="1.0"?><sitemapindex>${maps.map((u) => `<sitemap><loc>${u}</loc></sitemap>`).join('')}</sitemapindex>`;

test('section = first path segment after an optional language prefix', () => {
  assert.equal(sectionOf('https://example.com/'), '/');
  assert.equal(sectionOf('https://example.com/sv/'), '/');
  assert.equal(sectionOf('https://example.com/blog/post-1'), '/blog/');
  assert.equal(sectionOf('https://example.com/sv/blog/inlagg'), '/blog/');
  assert.equal(sectionOf('https://example.com/en-gb/products/x'), '/products/');
  assert.equal(sectionOf('https://example.com/Blog/'), '/blog/');
  assert.equal(sectionOf('https://example.com/about'), '/about/');
});

test('sampling: home first, largest sections first, deep then hub, template sections get two deep pages, capped', () => {
  const urls = [
    'https://example.com/',
    'https://example.com/about',
    'https://example.com/blog/',
    'https://example.com/blog/a', 'https://example.com/blog/b', 'https://example.com/blog/c',
    ...Array.from({ length: 40 }, (_, i) => `https://www.example.com/products/item-${i}`),
    'https://other.example.org/blog/x',
  ];
  const { picks, sections } = samplePages('https://example.com/', urls);
  assert.deepEqual(picks[0], { url: 'https://example.com/', section: '/', role: 'home' });
  assert.deepEqual(sections.map((s) => s.section), ['/products/', '/blog/', '/about/']);
  assert.equal(sections[0].urlCount, 40);
  // Round 1 takes one page per section in size order (a deep page first), round 2 the second.
  assert.deepEqual(picks.slice(1).map((p) => p.url), [
    'https://example.com/products/item-0', 'https://example.com/blog/a', 'https://example.com/about',
    'https://example.com/products/item-20', 'https://example.com/blog/',
  ]);
  assert.equal(picks.find((p) => p.url.endsWith('/blog/')).role, 'hub');
  assert.ok(picks.every((p) => p.url.startsWith('https://example.com/')), 'moved to the home host, other sites dropped');

  const many = Array.from({ length: 30 }, (_, i) => `https://example.com/s${i}/page`);
  assert.equal(samplePages('https://example.com/', many).picks.length, MAX_PAGES);
});

test('discovery: robots Sitemap line, sitemap index children (capped) and home-page links as fallback', async () => {
  const served = {
    'https://example.com/maps/index.xml': index(Array.from({ length: 7 }, (_, i) => `https://example.com/maps/${i}.xml`)),
    ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`https://example.com/maps/${i}.xml`, sitemap([`https://example.com/s${i}/a`, `https://example.com/s${i}/b`])])),
  };
  const asked = [];
  const get = async (url) => { asked.push(url); return served[url] ? { status: 200, body: served[url] } : { status: 404, body: '' }; };
  const found = await discoverSiteUrls('https://example.com', 'Sitemap: https://example.com/maps/index.xml\nSitemap: https://elsewhere.example.org/s.xml', '', get);
  assert.equal(found.source, 'sitemap');
  assert.equal(found.from, 'https://example.com/maps/index.xml');
  assert.equal(found.urls.length, 10, 'five child sitemaps read');
  assert.equal(found.partial, true);
  assert.ok(!asked.some((u) => u.includes('elsewhere')), 'never fetches another site');

  const none = async () => ({ status: 404, body: '' });
  const links = await discoverSiteUrls('https://example.se', '', '<a href="/tjanster/">x</a><a href="https://other.example.org/">y</a><a href="/bild.png">z</a>', none);
  assert.equal(links.source, 'links');
  assert.deepEqual(links.urls, ['https://example.se/tjanster/']);
  assert.equal((await discoverSiteUrls('https://example.se', '', '', none)).source, 'none');
});

test('pacing: at most two in flight, a gap between starts, the rest skipped after the deadline', async () => {
  let clock = 0, inFlight = 0, maxInFlight = 0;
  const starts = [];
  const sleep = async (ms) => { clock += ms; };
  const res = await runPaced([1, 2, 3, 4, 5, 6], async (n) => {
    starts.push(clock); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await Promise.resolve(); inFlight--; return n * 2;
  }, { deadline: 1000, concurrency: 2, gapMs: 400, now: () => clock, sleep });
  assert.ok(maxInFlight <= 2);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 400);
  assert.deepEqual(res.filter((r) => r.result).map((r) => r.result), [2, 4, 6]);
  assert.deepEqual(res.filter((r) => r.skipped).map((r) => r.item), [4, 5, 6]);
});

test('stub page: only an h1 and a short description', () => {
  assert.equal(isStubPage(page('<h1>Product X</h1><p>Short description of product X.</p>')), true);
  assert.equal(isStubPage(page(`<h1>Product X</h1><p>${words(40)}</p><h2>Details</h2><p>${words(40)}</p>`)), false);
  assert.equal(isStubPage(page(`<h1>Product X</h1><p>${words(200)}</p>`)), false);
  assert.equal(isStubPage(page('<p>No heading at all</p>')), false);
});

test('template text: near-identical own text in a section is flagged, shared navigation is not counted', () => {
  const generated = (name) => `<h1>${name}</h1><p>${name} is a great choice for anyone looking for quality. Our team has
    selected this option carefully so that you get the best experience possible every single time you visit us.
    Contact us today to learn more about how this can help you and your family with everything you need.</p>`;
  const own = (seed) => `<h1>${seed}</h1><p>${words(80, seed)}</p>`;
  const pages = [
    { url: 'https://example.com/city/a', section: '/city/', html: page(generated('Alpha')) },
    { url: 'https://example.com/city/b', section: '/city/', html: page(generated('Beta')) },
    { url: 'https://example.com/blog/x', section: '/blog/', html: page(own('x')) },
    { url: 'https://example.com/blog/y', section: '/blog/', html: page(own('y')) },
  ];
  const scores = templateScores(pages);
  const city = scores.find((s) => s.section === '/city/');
  const blog = scores.find((s) => s.section === '/blog/');
  assert.ok(city.similarity >= TEMPLATE_SIMILARITY, `city ${city.similarity}`);
  assert.ok(blog.similarity < 0.2, `blog ${blog.similarity}`);
});

test('redirects: a path that lands on / or on another host without the path is flagged', () => {
  assert.equal(dropsPath('https://example.com/llms.txt', 'https://www.example.com/'), true);
  assert.equal(dropsPath('https://example.com/blog/post', 'https://www.example.com/'), true);
  assert.equal(dropsPath('https://example.com/llms.txt', 'https://www.example.com/llms.txt'), false);
  assert.equal(dropsPath('https://example.com/blog/post/', 'https://example.com/blog/post'), false);
  assert.equal(dropsPath('https://example.com/', 'https://www.example.com/'), false);
  const c = redirectCheck('https://example.com/robots.txt', { status: 200, body: '', finalUrl: 'https://www.example.com/', hops: [{ url: 'https://example.com/robots.txt', status: 301 }, { url: 'https://www.example.com/', status: 200 }] });
  assert.equal(c.dropsPath, true);
  assert.equal(c.hops.length, 2);
  assert.equal(alternateOrigin('https://example.se'), 'https://www.example.se');
  assert.equal(alternateOrigin('https://www.example.se'), 'https://example.se');
});

test('canonical host and the .htaccess rule (www or bare variant) keep the path', () => {
  const home = [redirectCheck('https://example.com/', { status: 200, body: '', finalUrl: 'https://www.example.com/' })];
  assert.equal(canonicalOrigin(home, 'https://example.com'), 'https://www.example.com');
  const www = htaccessRedirectRule('https://www.example.com');
  assert.match(www, /RewriteCond %\{HTTP_HOST\} \^example\\\.com\$ \[NC\]/);
  assert.match(www, /RewriteRule \^ https:\/\/www\.example\.com%\{REQUEST_URI\} \[R=301,L\]/);
  const apex = htaccessRedirectRule('https://example.se');
  assert.match(apex, /\^www\\\.example\\\.se\$/);
  assert.match(apex, /https:\/\/example\.se%\{REQUEST_URI\}/);
  assert.match(REDIRECT_HOSTING_NOTE, /registrar/);
});

// A synthetic site: a template section of near-identical stubs, a blog with real text, and a bare host that
// forwards every path to the www home page.
function syntheticSite() {
  const origin = 'https://www.example.com';
  const products = Array.from({ length: 20 }, (_, i) => `${origin}/products/p${i}`);
  const blog = [`${origin}/blog/`, `${origin}/blog/first`, `${origin}/blog/second`];
  const served = {
    [`${origin}/sitemap.xml`]: sitemap([`${origin}/`, ...products, ...blog]),
    ...Object.fromEntries(products.map((u, i) => [u, page(`<h1>Product ${i}</h1><p>Short text for product ${i}.</p>`)])),
    [`${origin}/blog/`]: page(`<h1>Blog</h1><p>${words(120, 'hub')}</p><h2>Latest</h2><p>${words(250, 'hubb')}</p>`),
    [`${origin}/blog/first`]: page(`<h1>First</h1><p>${words(200, 'first')}</p><h2>More</h2><p>${words(200, 'firstb')}</p>`),
    [`${origin}/blog/second`]: page(`<h1>Second</h1><p>${words(200, 'second')}</p><h2>More</h2><p>${words(200, 'secondb')}</p>`),
  };
  const get = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'example.com') return { status: 200, body: '', finalUrl: `${origin}/`, hops: [{ url, status: 301 }, { url: `${origin}/`, status: 200 }] };
    if (u.pathname === '/') return { status: 200, body: page('<h1>Home</h1>'), finalUrl: url, hops: [{ url, status: 200 }] };
    return served[url] ? { status: 200, body: served[url], finalUrl: url } : { status: 404, body: '', finalUrl: url };
  };
  return { origin, get };
}

test('auditSite: sections, stubs, template text, redirect rec and a scope that lists the audited URLs', async () => {
  const { origin, get } = syntheticSite();
  let clock = 0;
  const audit = await auditSite({
    homeUrl: `${origin}/`, homeHtml: page(`<h1>Home</h1><p>${words(400, 'home')}</p>`), homeStatus: 200,
    enteredOrigin: 'https://example.com', robotsTxt: '', get, deadline: 60_000, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  assert.equal(audit.scope.mode, 'site');
  assert.equal(audit.scope.source, 'sitemap');
  assert.equal(audit.scope.urlsFound, 24);
  assert.equal(audit.scope.audited[0], `${origin}/`);
  assert.equal(audit.scope.audited.length, 5);
  const products = audit.sections.find((s) => s.section === '/products/');
  assert.equal(products.urlCount, 20);
  assert.equal(products.audited, 2);
  assert.equal(products.thin, 2);
  assert.equal(products.stubs, 2);
  assert.equal(products.estimatedThin, 20, 'labelled as an estimate in the rec');
  const blog = audit.sections.find((s) => s.section === '/blog/');
  assert.equal(blog.thin, 0);
  const keys = audit.recommendations.map((r) => r.key);
  assert.ok(keys.includes('section_thin'));
  assert.ok(keys.includes('section_stub_pages'));
  assert.ok(keys.includes('redirect_drops_path'));
  assert.match(audit.recommendations.find((r) => r.key === 'section_thin').issue, /estimate: about 20 pages/);
  assert.equal(audit.canonicalOrigin, origin);
  assert.ok(audit.redirects.some((r) => r.requested === 'https://example.com/llms.txt' && r.dropsPath));
  assert.ok(audit.summary.some((s) => /^2 of 5 audited pages have under 300 words/.test(s)), audit.summary.join(' | '));

  const line = siteScopeLine(audit.scope);
  assert.match(line, /^Scope: 5 pages audited, sampled by section from the XML sitemap \(24 URLs found\)/);
  assert.match(line, /estimates/);
  assert.doesNotMatch(line, /\ball pages\b|every page/i);
});

test('time budget: pages not reached are listed as not audited', async () => {
  const { origin, get } = syntheticSite();
  let clock = 0;
  const audit = await auditSite({
    homeUrl: `${origin}/`, homeHtml: page('<h1>Home</h1>'), homeStatus: 200, enteredOrigin: origin, robotsTxt: '', get,
    deadline: 500, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  assert.ok(audit.scope.notAudited.length > 0);
  assert.ok(audit.scope.notAudited.every((n) => n.reason === 'time_budget'));
  assert.match(siteScopeLine(audit.scope), /not audited \(\d+ time budget\)/);
  assert.ok(audit.pages.some((p) => p.error === 'not audited (time budget)'));
});

test('site summary sentences', () => {
  const pages = [
    { url: 'https://example.se/', section: '/', role: 'home', status: 200, words: 500, rendering: 'server-rendered', thin: false, stub: false, schemaTypes: ['Organization'] },
    { url: 'https://example.se/a/x', section: '/a/', role: 'deep', status: 200, words: 20, rendering: 'partly', thin: true, stub: true, schemaTypes: [] },
    { url: 'https://example.se/b/y', section: '/b/', role: 'deep', status: null, error: 'not audited (time budget)' },
  ];
  assert.deepEqual(siteSummary(pages), [
    '1 of 2 audited pages have little text without JavaScript',
    '1 of 2 audited pages have under 300 words in the HTML response',
    '1 of 2 audited pages carry only a heading and a short description',
    '1 of 2 audited pages have no JSON-LD',
  ]);
});

test('fix brief: site scope line, audited URLs, section items and the redirect rule', () => {
  const scope = { mode: 'site', source: 'sitemap', from: 'https://www.example.com/sitemap.xml', partial: false, urlsFound: 24, audited: ['https://www.example.com/', 'https://www.example.com/products/p0'], notAudited: [{ url: 'https://www.example.com/blog/', reason: 'time_budget' }] };
  const audit = {
    url: 'https://www.example.com/', created_at: '2026-12-22T10:00:00Z', content_score: 50, freshness_score: 50, overall_score: 50, citability_score: 50, crawler_score: 80, llms_txt_score: 0, schema_score: 40, technical_score: 70,
    findings: { scope, canonicalOrigin: 'https://www.example.com', sections: [], redirects: [] },
    recommendations: [
      { key: 'section_thin', priority: 'high', category: 'Content', issue: 'Section /products/: 2 of 2 sampled pages have under 300 words', fix: 'Fix the template.', section: '/products/', urls: ['https://www.example.com/products/p0'] },
      { key: 'redirect_drops_path', priority: 'high', category: 'Technical', issue: 'Redirect drops the path', fix: 'Keep the path.', urls: ['https://example.com/llms.txt'] },
    ],
  };
  const brief = buildFixBrief(audit);
  assert.ok(brief.includes(siteScopeLine(scope)));
  assert.ok(brief.includes('https://www.example.com/products/p0'));
  assert.ok(brief.includes('not audited (time budget)'));
  assert.ok(brief.includes('RewriteRule ^ https://www.example.com%{REQUEST_URI} [R=301,L]'));
  assert.match(brief, /registrar/);
});

test('dashboard renders site audits and keeps single-URL audits', () => {
  const tab = readFileSync(new URL('../../src/components/dashboard/tabs/AIVisibilityTab.tsx', import.meta.url), 'utf8');
  assert.match(tab, /siteScopeLine\(/);
  assert.match(tab, /auditScopeLine\(audit\.url\)/);
  assert.match(tab, /findings\?\.scope\?\.mode === 'site'/);
  assert.match(tab, /estimate/);
});

test('geo-analyze runs site mode for the home page and stays single-URL for other URLs', () => {
  const src = readFileSync(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), 'utf8');
  assert.match(src, /auditSite\(/);
  assert.match(src, /siteMode/);
  assert.match(src, /site score = home page score/i);
});

function geoEndpoint() {
  const { origin, get } = syntheticSite();
  const inserts = [];
  const fetched = [];
  const query = (table) => {
    const q = {
      select() { return q; }, eq() { return q; },
      maybeSingle: async () => (table === 'sites' ? { data: { id: 's1', url: 'https://example.com', company_id: null }, error: null } : { data: null, error: null }),
      insert(row) { inserts.push({ table, row }); return q; },
      single: async () => ({ data: { ...inserts.at(-1)?.row, id: 'a1' }, error: null }),
    };
    return q;
  };
  const service = { from: query, rpc: async () => ({ data: null, error: null }) };
  const userClient = { auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } };
  // Like safeFetch: the bare domain redirects to www and keeps nothing of the path (the case the rec is about).
  const safeFetch = async (url) => {
    fetched.push(url);
    const u = new URL(url);
    const target = u.hostname === 'example.com' ? `${origin}/` : url;
    const r = await get(target);
    const hops = target === url ? [{ url, status: r.status }] : [{ url, status: 301 }, { url: target, status: r.status }];
    return { ...r, finalUrl: target, hops, headers: new Headers({ 'content-type': r.status === 200 ? 'text/html' : 'text/plain' }) };
  };
  const handler = loadHandler(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), {
    env: { SUPABASE_URL: 'https://x.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' },
    fetch: async () => { throw new Error('no network'); },
    mocks: {
      '_shared/supabase.ts': { createClient: (_u, key) => (key === 'service' ? service : userClient) },
      '_shared/safe-fetch.ts': { safeFetch },
      'deno.land/std@0.168.0/http/server.ts': { serve: (fn) => { globalThis.__geoSiteHandler = fn; } },
    },
  });
  const run = async (body) => {
    const res = await (handler ?? globalThis.__geoSiteHandler)(new Request('https://x.invalid/fn', {
      method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ siteId: 's1', ...body }),
    }));
    return { body: await res.json(), row: inserts.filter((i) => i.table === 'geo_audits').at(-1)?.row };
  };
  return { origin, run, fetched };
}

test('geo-analyze end to end: the home page runs site mode on the canonical host, a deep URL stays single-URL', { timeout: 60_000 }, async () => {
  const { origin, run, fetched } = geoEndpoint();
  const { body, row } = await run({ url: 'https://example.com/' });
  assert.equal(body.success, true, body.error);
  assert.equal(row.findings.scope.mode, 'site');
  assert.equal(row.findings.canonicalOrigin, origin);
  assert.match(row.findings.auditScope, /^Scope: \d+ pages audited, sampled by section from the XML sitemap/);
  assert.ok(fetched.includes(`${origin}/robots.txt`), 'site files are read on the host the page ends on');
  assert.ok(fetched.includes(`${origin}/llms.txt`));
  assert.ok(row.recommendations.some((r) => r.key === 'section_thin'));
  assert.ok(row.recommendations.some((r) => r.key === 'redirect_drops_path'));
  assert.equal(row.score_version, 8);
  assert.ok(Array.isArray(row.findings.sections) && Array.isArray(row.findings.pages) && Array.isArray(row.findings.redirects));

  const single = await run({ url: `${origin}/blog/first` });
  assert.equal(single.body.success, true, single.body.error);
  assert.equal(single.row.findings.scope, undefined);
  assert.match(single.row.findings.auditScope, /^Scope: one URL audited \(/);
});

// Header fingerprints: the site's own 200 response vs. the redirect. Synthetic hosts only.
const SITE_HEADERS = ['content-security-policy', 'strict-transport-security', 'referrer-policy', 'x-content-type-options', 'date', 'content-type'];
const siteHome = () => redirectCheck('https://www.example.com/', { status: 200, body: '', finalUrl: 'https://www.example.com/', hops: [{ url: 'https://www.example.com/', status: 200, headerNames: SITE_HEADERS, server: 'Apache' }] });
const bareRedirect = (headerNames, server) => redirectCheck('https://example.com/llms.txt', {
  status: 200, body: '', finalUrl: 'https://www.example.com/',
  hops: [{ url: 'https://example.com/llms.txt', status: 301, headerNames, server }, { url: 'https://www.example.com/', status: 200, headerNames: SITE_HEADERS, server: 'Apache' }],
});

test('redirect origin: lacks the site headers and another server = likely before the web server', () => {
  const [, fwd] = classifyRedirects([siteHome(), bareRedirect(['date', 'location', 'content-type'], 'nginx')], 'https://www.example.com');
  assert.equal(fwd.madeBy, 'before_web_server');
  assert.deepEqual(fwd.missingHeaders, ['content-security-policy', 'strict-transport-security', 'referrer-policy', 'x-content-type-options']);
  assert.equal(fwd.redirectServer, 'nginx');
  assert.equal(fwd.siteServer, 'apache');
  // Per-response headers never count as missing.
  assert.ok(!fwd.missingHeaders.includes('date'));
});

test('redirect origin: same headers = the web server; no header data or mixed signals = unknown', () => {
  const [, own] = classifyRedirects([siteHome(), bareRedirect([...SITE_HEADERS, 'location'], 'Apache/2.4')], 'https://www.example.com');
  assert.equal(own.madeBy, 'web_server');
  const old = redirectCheck('https://example.com/llms.txt', { status: 200, body: '', finalUrl: 'https://www.example.com/', hops: [{ url: 'https://example.com/llms.txt', status: 301 }] });
  assert.equal(classifyRedirects([siteHome(), old], 'https://www.example.com')[1].madeBy, 'unknown');
  const one = bareRedirect(['strict-transport-security', 'referrer-policy', 'x-content-type-options'], 'Apache');
  assert.equal(classifyRedirects([siteHome(), one], 'https://www.example.com')[1].madeBy, 'unknown');
  // No baseline (the canonical home page was not a single 200) = unknown.
  assert.equal(classifyRedirects([bareRedirect([], 'nginx')], 'https://www.example.com')[0].madeBy, 'unknown');
});

test('redirect rec: host forwarding leads with the panel step, says likely, names no hosting company', () => {
  const checks = classifyRedirects([siteHome(), bareRedirect(['location'], 'nginx')], 'https://www.example.com');
  const rec = redirectRecommendation(checks, 'https://www.example.com');
  assert.match(rec.issue, /likely host or registrar forwarding/);
  assert.match(rec.fix, /likely made before the web server/);
  assert.match(rec.fix, /`content-security-policy`/);
  assert.match(rec.fix, /control panel, remove the forwarding for example\.com/);
  assert.ok(rec.fix.indexOf('control panel') < rec.fix.indexOf('.htaccess rule in the fix brief'));
  const own = redirectRecommendation(classifyRedirects([siteHome(), bareRedirect([...SITE_HEADERS], 'Apache')], 'https://www.example.com'), 'https://www.example.com');
  assert.match(own.fix, /site's own web server likely makes it/);
  assert.doesNotMatch(own.fix, /control panel/);
});

test('fix brief: host forwarding = panel step first, curl check with path, query string and a site header', () => {
  const redirects = classifyRedirects([siteHome(), bareRedirect(['location'], 'nginx')], 'https://www.example.com');
  const rec = redirectRecommendation(redirects, 'https://www.example.com');
  const audit = {
    url: 'https://www.example.com/', created_at: '2026-12-23T10:00:00Z', content_score: 50, freshness_score: 50, overall_score: 50, citability_score: 50, crawler_score: 80, llms_txt_score: 0, schema_score: 40, technical_score: 70, score_version: 8,
    findings: { canonicalOrigin: 'https://www.example.com', redirects }, recommendations: [rec],
  };
  const brief = buildFixBrief(audit);
  assert.match(brief, /1\. In the hosting or domain registrar's control panel/);
  assert.ok(brief.indexOf('control panel') < brief.indexOf('RewriteRule'));
  assert.ok(brief.includes('`curl -sI "https://example.com/llms.txt?x=1"`: `Location: https://www.example.com/llms.txt?x=1`'));
  assert.ok(brief.includes('carries `content-security-policy`'));
  assert.doesNotMatch(brief, /REDIRECT_HOSTING_NOTE|loopia/i);
  // An older audit without header data keeps the generic rule, note and check.
  const old = buildFixBrief({ ...audit, findings: { canonicalOrigin: 'https://www.example.com', redirects: redirects.map(({ madeBy, ...c }) => c) }, recommendations: [{ ...rec, issue: 'Redirect drops the path', fix: 'Keep the path.' }] });
  assert.doesNotMatch(old, /control panel, remove/);
  assert.ok(old.includes(REDIRECT_HOSTING_NOTE));
  assert.match(old, /same path and query string/);
});
