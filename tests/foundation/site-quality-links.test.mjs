// Link check (spec 2026-12-24-site-quality-checks-design.md, phase 1): the pure rules, and whole runs against the real
// migration in PGlite with a made-up site instead of the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { displayUrl, extractLinks, judgeError, judgeResponse, LINK_UA, needsRetry, robotsAllows } from '../../supabase/functions/_shared/site-quality/links.ts';
import { runLinkStep } from '../../supabase/functions/_shared/site-quality/run.ts';

const SITE = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('links: resolved, decoded, unique, with their text; scripts and other schemes are left out', () => {
  const html = `<!-- <a href="/comment">x</a> --><script>var a='<a href="/script">x</a>'</script>
    <a class="x" href="/a?x=1&amp;y=2#top">First <b>link</b></a><a href='/a?x=1&y=2'>again</a><a href=b.html>B</a>
    <a href="mailto:a@b.se">m</a><a href="tel:1">t</a><a href="#here">h</a><a href="javascript:void(0)">j</a>
    <a href="https://user:pw@x.test/">c</a><a href="//cdn.test/z"><img alt="Logo" src="l.png"></a><a name="anchor">n</a>`;
  assert.deepEqual(extractLinks(html, 'https://s.test/dir/page').map((l) => [l.url, l.text]), [
    ['https://s.test/a?x=1&y=2', 'First link'], ['https://s.test/dir/b.html', 'B'], ['https://cdn.test/z', 'Logo']]);
  assert.equal(extractLinks('<base href="/sub/"><a href="x">x</a>', 'https://s.test/')[0].url, 'https://s.test/sub/x');
});

test('links: hostile HTML stays fast', () => {
  const started = Date.now();
  for (const html of ['<a '.repeat(300_000), '<a href="'.repeat(200_000), '<!--'.repeat(300_000), '<script>'.repeat(200_000), '<a href="/x">'.repeat(100_000)]) extractLinks(html, 'https://s.test/');
  assert.ok(Date.now() - started < 15_000, `${Date.now() - started} ms`);
});

test('what the owner sees never holds an email or a token from a query', () => {
  assert.equal(displayUrl('https://s.test/p?id=42&mail=jane%40example.com#x'), 'https://s.test/p?id=42&mail=masked');
});

test('states follow the spec; unclear is never called broken', () => {
  const r = (status, hops = 1, body = '') => judgeResponse('https://x.test/', { status, hops: Array(hops).fill({}), body }).state;
  assert.deepEqual([404, 410, 500, 503, 401, 403, 429, 999, 400, 200].map((s) => r(s)),
    ['broken', 'broken', 'server_error', 'server_error', 'unclear', 'unclear', 'unclear', 'unclear', 'unclear', 'ok']);
  assert.deepEqual([r(200, 2), r(200, 3)], ['ok', 'redirect_chain']);
  assert.equal(r(503, 1, 'Just a moment... cf-chl'), 'unclear');
  assert.equal(r(200, 1, '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>' + 'Contact us today. '.repeat(40)), 'ok', 'a form with Turnstile is the page');
  assert.equal(judgeResponse('http://x.test/', { status: 200, hops: [{}], body: '' }).state, 'insecure');
  const e = (msg, name) => judgeError(Object.assign(new Error(msg), name ? { name } : {})).state;
  assert.deepEqual([e('dns error: failed to lookup address'), e('Too many redirects'), e('Blocked host'), e('x', 'TimeoutError'), e('connection refused')],
    ['broken', 'redirect_chain', 'not_tested', 'unclear', 'unclear']);
  assert.ok(needsRetry({ state: 'broken' }, 1) && needsRetry({ state: 'server_error' }, 1));
  assert.ok(!needsRetry({ state: 'broken' }, 2) && !needsRetry({ state: 'unclear' }, 1));
});

test('robots.txt: own group first, longest rule wins, wildcards', () => {
  const txt = 'User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$\n\nUser-agent: GPTBot\nDisallow: /';
  assert.deepEqual(['/', '/private/x', '/private/open/1', '/a.pdf', '/a.pdf?x'].map((p) => robotsAllows(txt, p)), [true, false, true, false, true]);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\nUser-agent: CortIQ-LinkCheck\nDisallow:', '/x'), true);
  assert.equal(robotsAllows('', '/x'), true);
});

// ---------- whole runs ----------
async function setup() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, domain text, user_id uuid, is_active boolean DEFAULT true);
    CREATE TABLE public.site_uptime (site_id uuid, snippet_seen_at timestamptz);
    CREATE TABLE public.page_views (site_id uuid, url text, viewed_at timestamptz DEFAULT now());
    CREATE TABLE public.aggregate_pages_daily (site_id uuid, day date, path text, pageviews integer);
    CREATE TABLE public.gdpr_settings (site_id uuid, data_retention_days integer);
    GRANT SELECT ON public.sites TO authenticated;
    INSERT INTO public.sites VALUES ('${SITE}', 's.test', '${OWNER}', true), ('${OTHER}', 'o.test', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
    INSERT INTO public.site_uptime VALUES ('${SITE}', now());
    INSERT INTO public.page_views (site_id, url) SELECT '${SITE}', 'https://s.test/pop' FROM generate_series(1, 7);
    INSERT INTO public.page_views (site_id, url) VALUES ('${SITE}', 'https://s.test/order/12345678');`);
  await pg.exec(readFileSync(new URL('../../supabase/migrations/20261231200050_site_quality_links.sql', import.meta.url), 'utf8'));
  return pg;
}
// The few supabase-js calls run.ts makes, against PGlite.
function client(pg) {
  const val = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
  const wrap = async (f) => { try { return { data: await f(), error: null }; } catch (error) { return { data: null, error }; } };
  return {
    rpc(name, args = {}) {
      const keys = Object.keys(args); let limit = '';
      const run = () => wrap(async () => (await pg.query(`SELECT * FROM public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})${limit}`, keys.map((k) => val(args[k])))).rows);
      return { limit(n) { limit = ` LIMIT ${n}`; return run(); }, then: (a, b) => run().then(a, b) };
    },
    from(table) {
      const params = [], where = [], order = []; let head = '', tail = '';
      const p = (v) => { params.push(val(v)); return `$${params.length}`; };
      const q = {
        select(c) { head = `SELECT ${c} FROM public.${table}`; return q; },
        update(row) { head = `UPDATE public.${table} SET ${Object.entries(row).map(([k, v]) => `${k} = ${p(v)}`).join(', ')}`; return q; },
        upsert(rows) { const cols = Object.keys(rows[0]); head = `INSERT INTO public.${table} (${cols}) VALUES ${rows.map((r) => `(${cols.map((c) => p(r[c])).join(',')})`).join(',')} ON CONFLICT DO NOTHING`; return q; },
        eq(c, v) { where.push(`${c} = ${p(v)}`); return q; }, lte(c, v) { where.push(`${c} <= ${p(v)}`); return q; },
        is(c) { where.push(`${c} IS NULL`); return q; },
        order(c, o) { order.push(`${c}${o?.ascending === false ? ' DESC' : ''}`); return q; }, limit(n) { tail = ` LIMIT ${n}`; return q; },
        then: (a, b) => wrap(async () => (await pg.query(`${head}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}${order.length ? ` ORDER BY ${order}` : ''}${tail}`, params)).rows).then(a, b),
      };
      return q;
    },
  };
}
const asOwner = async (pg, sql) => {
  await pg.exec(`SET test.uid = '${OWNER}'; SET ROLE authenticated;`);
  try { return (await pg.query(sql)).rows; } finally { await pg.exec('RESET ROLE'); }
};
const start = (pg) => asOwner(pg, `SELECT public.start_link_check('${SITE}')`);
const findings = async (pg) => (await asOwner(pg, `SELECT target, state, pages, views, link_text FROM public.get_link_findings('${SITE}')`));

/** pages: path or absolute url → [status, body | location]. Runs steps until the run ends; every wait is skipped. */
async function run(pg, pages, { maxSteps = 12 } = {}) {
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url);
    if (url.includes('s.test') && !url.includes('robots') && !url.includes('sitemap')) assert.ok(init.headers['User-Agent'] === LINK_UA || new URL(url).pathname === '/', url);
    const hit = pages[url] ?? pages[url.replace('https://s.test', '')];
    if (hit instanceof Error) throw hit;
    const [status, body] = hit ?? [404, 'nope'];
    if (status >= 300 && status < 400) return new Response(null, { status, headers: { location: body } });
    return new Response(body, { status, headers: { 'content-type': body.startsWith('<?xml') ? 'application/xml' : 'text/html' } });
  };
  let step, n = 0, retried = false;
  do {
    await pg.exec(`UPDATE site_quality_runs SET next_step_at = now() WHERE status IN ('queued','running')`);
    const [r] = (await pg.query('SELECT * FROM claim_link_check()')).rows;
    r.created_at = new Date(r.created_at).toISOString();
    step = await runLinkStep(client(pg), r, { fetchImpl, resolve: null, gapMs: 0 });
    if (step === 'continues') {
      const waiting = (await pg.query(`SELECT count(*)::int AS n FROM site_quality_targets WHERE state IS NULL AND not_before > now() + interval '9 minutes'`)).rows[0].n;
      retried ||= waiting > 0;
      await pg.exec('UPDATE site_quality_targets SET not_before = now() WHERE state IS NULL');
    }
    assert.ok(++n < maxSteps, 'the run does not end');
  } while (['planned', 'continues'].includes(step));
  await pg.exec(`UPDATE site_quality_runs SET created_at = created_at - interval '1 day'`);
  return { step, asked, retried };
}
const sitemap = (...paths) => [200, `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>https://s.test${p}</loc></url>`).join('')}</urlset>`];
const BASE = {
  '/robots.txt': [200, 'User-agent: *\nDisallow: /hidden\nSitemap: https://s.test/sitemap.xml'],
  '/sitemap.xml': sitemap('/', '/one', '/listed-gone', '/hidden/page'),
  '/': [200, '<a href="/one">One</a><a href="/gone">Gone</a><a href="https://ext.test/ok">Ext</a>'],
  '/one': [200, '<a href="/gone">Also gone</a><a href="http://ext.test/plain">Plain</a><a href="https://wall.test/">Wall</a><a href="/r1">Chain</a>'],
  '/pop': [200, '<a href="/gone">Popular</a><a href="/hidden/x">Hidden</a><a href="https://down.test/">Down</a>'],
  '/r1': [301, '/r2'], '/r2': [302, '/one'],
  'https://ext.test/ok': [200, 'x'], 'http://ext.test/plain': [200, 'x'], 'https://wall.test/': [403, 'no'], 'https://down.test/': [503, 'x'],
};

test('a run finds each kind of problem, tries broken links twice and ranks by page views', async () => {
  const pg = await setup();
  try {
    await start(pg);
    const r = await run(pg, BASE);
    assert.equal(r.step, 'done');
    assert.ok(r.retried, 'broken links wait ten minutes for a second try');
    assert.equal(r.asked.filter((u) => u === 'https://s.test/gone').length, 2);
    assert.ok(!r.asked.some((u) => u.includes('/hidden/')), 'robots.txt is honoured');
    assert.ok(!r.asked.some((u) => u.includes('/order/')), 'a measured path with an id is not opened');
    const got = await findings(pg);
    assert.deepEqual(got.map((f) => [f.target, f.state]), [
      ['https://s.test/gone', 'broken'], ['https://s.test/listed-gone', 'broken'], ['https://down.test/', 'server_error'],
      ['https://s.test/r1', 'redirect_chain'], ['http://ext.test/plain', 'insecure'], ['https://wall.test/', 'unclear']]);
    assert.deepEqual(got[0].pages, ['/pop', '/', '/one']);
    assert.equal(Number(got[0].views), 7);
    assert.deepEqual([got[1].pages, got[1].views], [['/sitemap.xml'], null]);
    const [run1] = await asOwner(pg, 'SELECT status, pages_planned, pages_tested, links_found, links_tested FROM site_quality_runs');
    assert.deepEqual([run1.status, run1.pages_planned, run1.pages_tested], ['done', 5, 3]);
    assert.ok(run1.links_tested < run1.links_found);
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM site_quality_occurrences')).rows[0].n, 0, 'the queue is emptied');
  } finally { await pg.close(); }
});

test('the next run closes what was fixed and keeps what it could not see', async () => {
  const pg = await setup();
  try {
    await start(pg); await run(pg, BASE);
    await start(pg);
    await run(pg, { ...BASE,
      '/': [200, '<a href="/one">One</a>'],                      // the link to /gone is removed here
      '/one': [500, 'x'],                                        // this page cannot be read
      '/pop': [200, '<a href="/gone">Popular</a><a href="https://down.test/">Down</a>'],
      'https://down.test/': [200, 'x'],                          // works again
      '/gone': [403, 'no'],                                      // unclear must not replace broken
      '/sitemap.xml': sitemap('/', '/one'),
    });
    const got = await findings(pg);
    assert.deepEqual(got.map((f) => [f.target, f.state, [...f.pages].sort()]), [
      ['https://s.test/gone', 'broken', ['/one', '/pop']],
      ['https://s.test/one', 'server_error', ['/', '/sitemap.xml']],
      ['https://s.test/r1', 'redirect_chain', ['/one']],
      ['http://ext.test/plain', 'insecure', ['/one']],
      ['https://wall.test/', 'unclear', ['/one']]]);
  } finally { await pg.close(); }
});

test('a failed or partial run closes nothing', async () => {
  const pg = await setup();
  try {
    await start(pg); await run(pg, BASE);
    const before = await findings(pg);
    await pg.exec(`DELETE FROM page_views; DELETE FROM aggregate_pages_daily`);
    await start(pg);
    const { rows: [r] } = await pg.query('SELECT * FROM claim_link_check()');
    await pg.query(`SELECT finish_link_check($1, 'partial', 'x')`, [r.run_id]);
    assert.deepEqual((await findings(pg)).map((f) => f.target).sort(), before.map((f) => f.target).sort());
  } finally { await pg.close(); }
});

test('only the owner of a site CortIQ measures can start a run, one at a time and once a day', async () => {
  const pg = await setup();
  try {
    await assert.rejects(asOwner(pg, `SELECT public.start_link_check('${OTHER}')`), /not allowed/);
    await assert.rejects(asOwner(pg, `SELECT * FROM public.get_link_findings('${OTHER}')`), /not allowed/);
    await start(pg);
    await assert.rejects(start(pg), /already running/);
    const { rows: [r] } = await pg.query('SELECT * FROM claim_link_check()');
    assert.equal((await pg.query('SELECT * FROM claim_link_check()')).rows.length, 0, 'the lease keeps a second worker away');
    await pg.query(`SELECT finish_link_check($1, 'done')`, [r.run_id]);
    await assert.rejects(start(pg), /checked today/);
    await pg.exec(`UPDATE site_quality_runs SET created_at = now() - interval '2 days'; DELETE FROM site_uptime; DELETE FROM page_views`);
    await assert.rejects(start(pg), /has not seen its tracking/);
    for (const sql of ['SELECT * FROM site_quality_targets', 'SELECT * FROM site_quality_occurrences', 'SELECT * FROM claim_link_check()',
      `INSERT INTO site_quality_findings (site_id, target, page_path, state) VALUES ('${SITE}', 'x', '/', 'broken')`]) {
      await assert.rejects(asOwner(pg, sql), /permission denied/, sql);
    }
  } finally { await pg.close(); }
});

test('over the link limit an address is "not tested", which never closes a finding', async () => {
  const pg = await setup();
  try {
    await start(pg);
    const { rows: [r] } = await pg.query('SELECT * FROM claim_link_check()');
    const link = (n) => ({ url: `https://x.test/${n}`, display: `https://x.test/${n}`, host: 'x.test', text: '' });
    await pg.query('SELECT add_link_check_links($1, $2, $3, 2)', [r.run_id, '/', JSON.stringify([link(1), link(2), link(3)])]);
    assert.deepEqual((await pg.query('SELECT state FROM site_quality_targets ORDER BY url')).rows.map((x) => x.state), [null, null, 'not_tested']);
  } finally { await pg.close(); }
});

test('the view claims nothing about the site as a whole and never calls an unclear link broken', () => {
  const ui = readFileSync(new URL('../../src/components/dashboard/tabs/SiteQualityTab.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /\bcompliant\b|WCAG|\baccessible\b|all links work|100 ?%|health score/i);
  assert.match(ui, /unclear: \{ label: 'Could not check'/);
  assert.match(ui, /'Not measured'/);
  const fn = readFileSync(new URL('../../supabase/functions/site-quality/index.ts', import.meta.url), 'utf8');
  assert.ok(fn.indexOf('site_quality_cron_secret_matches') < fn.indexOf('claim_link_check'), 'the secret is checked first');
});
