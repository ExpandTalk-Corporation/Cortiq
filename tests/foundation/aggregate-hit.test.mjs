// tests/foundation/aggregate-hit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SITE = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = 'tk_' + 'a'.repeat(32);
const ACCOUNT_KEY = 'acct_' + 'b'.repeat(32);
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';
const GOALS = [
  { id: 'g-form', name: 'Demo form', type: 'form_submission', selector: '#demo-form', value: 100 },
  { id: 'g-thanks', name: 'Thank-you page', type: 'page_visit', selector: '/tack' },
  { id: 'g-click', name: 'Phone', type: 'phone_click', selector: 'a[href^=tel]' },
];

function setup({ site = { id: SITE, user_id: OWNER, is_active: true, domain: 'https://www.shop.test/', aggregate_measurement: true, conversion_goals: GOALS },
                 company = null, domainSiteId = null, rate = { data: true, error: null }, salt = { data: { salt: 'f'.repeat(64), day: '2026-12-11', at: '2026-12-11T10:00:00.000Z' }, error: null },
                 ingest = { data: true, error: null } } = {}) {
  const rpcCalls = [];
  const db = mockDatabase(
    (op) => {
      if (op.table === 'sites') {
        const byKey = op.filters.find(([k]) => k === 'tracking_id');
        if (byKey) return { data: byKey[1] === KEY ? site : null, error: null };
        const byId = op.filters.find(([k]) => k === 'id');
        return { data: byId && site && byId[1] === site.id ? site : null, error: null };
      }
      if (op.table === 'companies') return { data: company, error: null };
      return { data: null, error: null };
    },
    async (name, args) => {
      rpcCalls.push({ name, args });
      if (name === 'check_rate_limit') return rate;
      if (name === 'aggregate_site_salt') return salt;
      if (name === 'resolve_site_by_domain') return { data: domainSiteId, error: null };
      if (name === 'ingest_aggregate_hit') return ingest;
      return { data: true, error: null };
    },
  );
  return { ...db, rpcCalls, handler: loadEdge('aggregate-hit', db.client) };
}

const post = (body, { key = KEY, ua = CHROME, headers = {} } = {}) => new Request('https://fn.test/aggregate-hit', {
  method: 'POST',
  headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'user-agent': ua, 'cf-connecting-ip': '203.0.113.9', ...headers },
  body: JSON.stringify(body),
});
const ingests = (rpcCalls) => rpcCalls.filter((c) => c.name === 'ingest_aggregate_hit').map((c) => c.args);

test('pageview: sanitized ingest, page-visit goal emitted, form goals returned without names', async () => {
  const { handler, rpcCalls } = setup();
  const res = await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://www.shop.test/tack/?email=a@b.se#x',
    referrer: 'https://www.linkedin.com/feed/?trk=1', utm: { utm_source: 'linkedin', utm_medium: 'paid', utm_campaign: 'q4' } }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { goals: [{ id: 'g-form', selector: '#demo-form' }] });
  const [view, goal] = ingests(rpcCalls);
  assert.equal(view.p_kind, 'pageview');
  assert.equal(view.p_path, '/tack');
  assert.equal(view.p_referrer_domain, 'linkedin.com');
  assert.equal(view.p_utm_source, 'linkedin');
  assert.equal(view.p_device, 'desktop');
  assert.match(view.p_hash, /^[0-9a-f]{64}$/);
  assert.equal(goal.p_kind, 'goal');
  assert.equal(goal.p_goal_id, 'g-thanks');
  assert.equal(goal.p_goal_name, 'Thank-you page');
  // IP and UA never leave the function.
  const serialized = JSON.stringify(rpcCalls);
  assert.equal(serialized.includes('203.0.113.9'), false);
  assert.equal(serialized.includes('Chrome/130'), false);
});

test('pageview dropped by the burst filter: skipped, and no page-visit goal is ingested', async () => {
  const { handler, rpcCalls } = setup({ ingest: { data: false, error: null } });
  const res = await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://www.shop.test/tack' }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { skipped: 'burst' });
  assert.deepEqual(ingests(rpcCalls).map((a) => a.p_kind), ['pageview']);
});

test('engagement: ms forwarded as p_value without source; invalid ms rejected', async () => {
  const { handler, rpcCalls } = setup();
  const res = await handler(post({ siteId: SITE, kind: 'engagement', url: 'https://www.shop.test/pricing', ms: 12345.6 }));
  assert.equal(res.status, 204);
  const [hit] = ingests(rpcCalls);
  assert.equal(hit.p_kind, 'engagement');
  assert.equal(hit.p_value, 12346);
  assert.equal(hit.p_path, '/pricing');
  assert.equal(hit.p_referrer_domain, '');
  assert.equal(hit.p_utm_source, '');
  for (const ms of [0, -5, 'x', undefined, 30 * 60 * 1000 + 1]) {
    const bad = await setup().handler(post({ siteId: SITE, kind: 'engagement', url: 'https://www.shop.test/', ms }));
    assert.equal(bad.status, 400, String(ms));
  }
});

test('form goal by id uses the configured name and value; unknown form falls back to content id', async () => {
  const { handler, rpcCalls } = setup();
  assert.equal((await handler(post({ siteId: SITE, kind: 'goal', url: 'https://shop.test/demo', goalId: 'g-form' }))).status, 204);
  assert.equal((await handler(post({ siteId: SITE, kind: 'goal', url: 'https://shop.test/demo', formId: 'contact', contentId: 'Contact form', value: 50 }))).status, 204);
  const [byId, fallback] = ingests(rpcCalls);
  assert.deepEqual([byId.p_goal_id, byId.p_goal_name, byId.p_value], ['g-form', 'Demo form', 100]);
  assert.deepEqual([fallback.p_goal_id, fallback.p_goal_name, fallback.p_value], ['form:contact', 'Contact form', 50]);
});

test('identifying free text never reaches the daily totals', async () => {
  const { handler, rpcCalls } = setup();
  await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://shop.test/order/48213377/jane%40example.com',
    utm: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'jane@example.com' } }));
  await handler(post({ siteId: SITE, kind: 'goal', url: 'https://shop.test/order/48213377',
    formId: '5f0c6c1e-7d2a-4b1e-9a3c-2f4e6d8b0a1c', contentId: '/order/48213377' }));
  const [view, goal] = ingests(rpcCalls);
  assert.equal(view.p_path, '/order/:id/:id');
  assert.deepEqual([view.p_utm_source, view.p_utm_medium, view.p_utm_campaign], ['newsletter', 'email', '']);
  assert.deepEqual([goal.p_goal_id, goal.p_goal_name], ['form:/order/:id', '/order/:id']);
});

test('click goals are not accepted without consent', async () => {
  const { handler, rpcCalls } = setup();
  await handler(post({ siteId: SITE, kind: 'goal', url: 'https://shop.test/', goalId: 'g-click' }));
  assert.equal(ingests(rpcCalls)[0].p_goal_id, 'form:/');
});

test('skips: disabled site, GPC, bots and audit tools (Review Focus 4), rate limit, limiter error, salt error', async () => {
  const cases = [
    [setup({ site: { id: SITE, user_id: OWNER, is_active: true, domain: 'shop.test', aggregate_measurement: false, conversion_goals: [] } }), {}, 'disabled'],
    [setup(), { headers: { 'sec-gpc': '1' } }, 'gpc'],
    [setup(), { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }, 'bot'],
    [setup(), { ua: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/130.0 Safari/537.36' }, 'bot'],
    [setup(), { ua: 'Mozilla/5.0 Chrome-Lighthouse' }, 'bot'],
    [setup(), { ua: '' }, 'bot'],
    [setup({ rate: { data: false, error: null } }), {}, 'rate_limited'],
    [setup({ rate: { data: null, error: { message: 'down' } } }), {}, 'unavailable'],
    [setup({ salt: { data: null, error: { message: 'down' } } }), {}, 'unavailable'],
  ];
  for (const [{ handler, rpcCalls }, opts, reason] of cases) {
    const res = await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://shop.test/' }, opts));
    assert.equal(res.status, 200, reason);
    assert.deepEqual(await res.json(), { skipped: reason });
    assert.equal(ingests(rpcCalls).length, 0, reason);
  }
});

test('bot pageviews are counted per class on enabled sites only, never ingested, always skipped', async () => {
  const counts = (rpcCalls) => rpcCalls.filter((c) => c.name === 'count_aggregate_bot').map((c) => c.args);
  const pv = { siteId: SITE, kind: 'pageview', url: 'https://shop.test/' };
  const cases = [
    [setup(), pv, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }, 'training_crawler'],
    [setup(), pv, { ua: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/130.0 Safari/537.36' }, 'generic_bot'],
    [setup(), pv, { ua: '' }, 'generic_bot'],
    [setup(), pv, { ua: 'curl/8.4.0 bot' }, 'generic_bot'],
    [setup(), pv, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)', key: 'tk_' + 'z'.repeat(32) }, null],
    [setup(), { ...pv, url: 'https://elsewhere.test/' }, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }, null],
    [setup(), { ...pv, kind: 'engagement', ms: 5000 }, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }, null],
    [setup({ site: { id: SITE, user_id: OWNER, is_active: true, domain: 'shop.test', aggregate_measurement: false, conversion_goals: [] } }),
      pv, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }, null],
    [setup({ rate: { data: false, error: null } }), pv, { ua: 'Mozilla/5.0 (compatible; GPTBot/1.2)' }, null],
  ];
  for (const [{ handler, rpcCalls }, body, opts, cls] of cases) {
    const res = await handler(post(body, opts));
    assert.equal(res.status, 200, String(cls));
    assert.deepEqual(await res.json(), { skipped: 'bot' });
    assert.equal(ingests(rpcCalls).length, 0);
    assert.deepEqual(counts(rpcCalls), cls ? [{ p_site_id: SITE, p_class: cls }] : [], `${opts.ua} ${body.url} ${body.kind}`);
    const rl = rpcCalls.find((c) => c.name === 'check_rate_limit');
    if (rl) assert.equal(rl.args.p_key, `aggbot:${SITE}`);
  }
});

test('Tracking Check runs are acknowledged without a lookup or an ingest', async () => {
  const { handler, rpcCalls } = setup();
  const res = await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://shop.test/' }, { ua: `${CHROME} CortIQ-TrackingCheck` }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).skipped, 'tracking_check');
  assert.equal(rpcCalls.length, 0);
});

test('auth and validation: bad key 401, wrong siteId 401, foreign host 400, bad kind 400, big body 413', async () => {
  assert.equal((await setup().handler(post({ siteId: SITE, kind: 'pageview', url: 'https://shop.test/' }, { key: null }))).status, 401);
  assert.equal((await setup().handler(post({ siteId: 'other', kind: 'pageview', url: 'https://shop.test/' }))).status, 401);
  assert.equal((await setup().handler(post({ siteId: SITE, kind: 'pageview', url: 'https://evilshop.test/' }))).status, 400);
  assert.equal((await setup().handler(post({ siteId: SITE, kind: 'click', url: 'https://shop.test/' }))).status, 400);
  assert.equal((await setup().handler(post({ siteId: SITE, kind: 'pageview', url: 'javascript:alert(1)' }))).status, 400);
  const big = await setup().handler(post({ siteId: SITE, kind: 'pageview', url: 'https://shop.test/' }, { headers: { 'content-length': String(20 * 1024) } }));
  assert.equal(big.status, 413);
});

test('WordPress account key resolves the site by domain, incl. www (Review Focus 3)', async () => {
  const company = { id: OWNER, is_active: true };
  const ok = setup({ company, domainSiteId: SITE });
  const res = await ok.handler(post({ siteId: OWNER, kind: 'pageview', url: 'https://www.shop.test/' }, { key: ACCOUNT_KEY }));
  assert.equal(res.status, 200);
  assert.equal(ingests(ok.rpcCalls)[0].p_site_id, SITE);

  const foreign = setup({ company: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', is_active: true }, domainSiteId: SITE });
  const denied = await foreign.handler(post({ siteId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'pageview', url: 'https://shop.test/' }, { key: ACCOUNT_KEY }));
  assert.equal(denied.status, 401);
});

test('site timezone: salt per site, and every ingest is keyed on the instant the salt was read at', async () => {
  const at = '2026-12-11T22:59:59.999Z';
  const { handler, rpcCalls } = setup({ salt: { data: { salt: 'e'.repeat(64), day: '2026-12-11', at }, error: null } });
  const res = await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://www.shop.test/tack' }));
  assert.equal(res.status, 200);
  const saltCalls = rpcCalls.filter((c) => c.name === 'aggregate_site_salt');
  assert.deepEqual(saltCalls.map((c) => c.args), [{ p_site_id: SITE }]);
  assert.equal(rpcCalls.some((c) => c.name === 'aggregate_daily_salt'), false);
  const keyed = rpcCalls.filter((c) => /^ingest_aggregate_(hit|country|goal_country)$/.test(c.name));
  assert.deepEqual([...new Set(keyed.map((c) => c.name))].sort(), ['ingest_aggregate_country', 'ingest_aggregate_goal_country', 'ingest_aggregate_hit']);
  for (const c of keyed) assert.equal(c.args.p_now, at, c.name);
});

test('site timezone: a salt row without its instant is unavailable, never an unkeyed ingest', async () => {
  const { handler, rpcCalls } = setup({ salt: { data: { salt: 'e'.repeat(64), day: '2026-12-11' }, error: null } });
  const res = await handler(post({ siteId: SITE, kind: 'pageview', url: 'https://www.shop.test/' }));
  assert.deepEqual(await res.json(), { skipped: 'unavailable' });
  assert.equal(ingests(rpcCalls).length, 0);
});
