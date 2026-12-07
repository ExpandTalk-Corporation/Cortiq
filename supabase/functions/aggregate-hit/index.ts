/**
 * aggregate-hit — consent-free aggregate measurement
 * (docs/superpowers/specs/2026-10-29-aggregate-measurement-and-pixel-readiness-design.md).
 *
 * Called by src/lib/aggregate-beacon.js on sites whose owner enabled sites.aggregate_measurement.
 * The beacon stores nothing on the device and sends no identifier. Here, IP + User-Agent are
 * folded into a hash salted per site and day (the site's day, sites.timezone; the salt is deleted
 * once that day has ended) and dropped; only the hash and sanitized dimensions reach
 * ingest_aggregate_hit: paths lose query and fragment,
 * and emails, IDs and tokens in paths, UTM values and form ids are masked or dropped
 * (_shared/aggregate.js). Never logs IP, UA or hash.
 *
 * Auth: Bearer = the site's tracking key (sites.tracking_id) with body.siteId = site id or owner
 * id, or the account key (companies.api_key_hash, WordPress plugin) with body.siteId = account id, in
 * which case the site is resolved from the page URL's domain and must belong to that account.
 *
 * Kinds: pageview, goal, and engagement ({ ms } of foreground time, GA4 definition) which only
 * adds to an existing visit and marks it engaged at 10 s.
 *
 * Conditions the page cannot fix (disabled, GPC, bots, bursts, rate limit, DB trouble) answer
 * 200 { skipped } so customers' consoles stay clean.
 *
 * Bots never become visits. A bot pageview on an enabled site is only counted per class (daily counter in
 * aggregate_filtered_daily, reason 'bot:<class>', no IP/UA/path) for the traffic baseline; it always answers
 * { skipped: 'bot' }, also for an unknown key. GPC is applied after the site's jurisdiction decision is logged.
 */
import { createClient } from '../_shared/supabase.ts';
import { findCompanyByAccountKey } from '../_shared/account-key.ts';
import { classifyBot, GENERIC_BOT_PATTERN } from '../_shared/ai-bot-registry.ts';
import { classifyAgent } from '../_shared/agent-ontology.ts';
import { normalizeGoals, matchPageVisitGoals } from '../_shared/conversion-goals.js';
import { normHost, ownsHost } from '../_shared/site-host.ts';
import { cleanPath, referrerSource, utmFrom, fallbackGoal, deviceFromUA, visitorHash } from '../_shared/aggregate.js';
import { resolveGeo, geoKey } from '../_shared/geo.ts';
import { jurisdictionGate, runShadow, signalsFrom, visitorFrom } from '../_shared/jurisdiction-edge.ts';
import { skipTrackingCheck } from '../_shared/tracking-check-ua.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_BODY_BYTES = 8 * 1024;
const MAX_ENGAGEMENT_MS = 30 * 60 * 1000;
const REQUESTS_PER_MINUTE = 600;
const BOT_COUNTS_PER_MINUTE = 600;
const SITE_COLUMNS = 'id, user_id, is_active, domain, aggregate_measurement, conversion_goals';
// Headless browsers and audit tools that do not match the AI bot registry.
const AUTOMATION_PATTERN = /HeadlessChrome|Lighthouse|PhantomJS|Puppeteer|Playwright|Selenium/i;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}
const skipped = (reason: string) => json({ skipped: reason });
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function isLikelyBot(ua: string): boolean {
  if (!ua) return true;
  return classifyBot(ua).registryMatch || GENERIC_BOT_PATTERN.test(ua) || AUTOMATION_PATTERN.test(ua);
}

/** Ontology class for the bot counter; headless tools, empty and browser-looking UAs are generic bots. */
export function botClass(ua: string): string {
  if (!ua || AUTOMATION_PATTERN.test(ua)) return 'generic_bot';
  const { classId } = classifyAgent(ua);
  return classId === 'web_agent' || classId === 'human_visitor' ? 'generic_bot' : classId;
}

// Counts one bot pageview per class for an enabled site whose host matches. Every failure is silent.
// deno-lint-ignore no-explicit-any
async function countBot(supabase: any, key: string, siteId: string, pageUrl: URL, ua: string) {
  const site = await resolveAggregateSite(supabase, key, siteId, pageUrl);
  if (!site?.aggregate_measurement) return;
  const siteHost = normHost(site.domain ?? '');
  const host = normHost(pageUrl.hostname);
  if (!siteHost || !host || !ownsHost(siteHost, host)) return;
  const { data: allowed, error } = await supabase.rpc('check_rate_limit', {
    p_key: `aggbot:${site.id}`, p_max_count: BOT_COUNTS_PER_MINUTE, p_window_sec: 60,
  });
  if (error || allowed === false) return;
  await supabase.rpc('count_aggregate_bot', { p_site_id: site.id, p_class: botClass(ua) });
}

// deno-lint-ignore no-explicit-any
async function resolveAggregateSite(supabase: any, key: string, siteId: string, pageUrl: URL) {
  const { data: byKey } = await supabase.from('sites').select(SITE_COLUMNS).eq('tracking_id', key).maybeSingle();
  if (byKey) {
    return byKey.is_active !== false && (siteId === byKey.id || siteId === byKey.user_id) ? byKey : null;
  }
  const company = await findCompanyByAccountKey<{ id: string; is_active: boolean }>(supabase, key, 'id, is_active');
  if (!company || company.is_active === false || company.id !== siteId) return null;
  const { data: domainSiteId } = await supabase.rpc('resolve_site_by_domain', { p_url: pageUrl.origin });
  if (!domainSiteId) return null;
  const { data: site } = await supabase.from('sites').select(SITE_COLUMNS).eq('id', domainSiteId as string).maybeSingle();
  return site && site.user_id === company.id && site.is_active !== false ? site : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  // Our own Tracking Check runs are acknowledged and never counted as visits.
  const tc = skipTrackingCheck(req, corsHeaders);
  if (tc) return tc;

  const auth = req.headers.get('authorization') ?? '';
  const key = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!/^[A-Za-z0-9+/=_-]{20,128}$/.test(key)) return json({ error: 'Missing or malformed key' }, 401);
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ error: 'Body too large' }, 413);

  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const kind = body?.kind;
  if (kind !== 'pageview' && kind !== 'goal' && kind !== 'engagement') {
    return json({ error: 'kind must be pageview, goal or engagement' }, 400);
  }
  const ms = kind === 'engagement' ? num(body.ms) : null;
  if (kind === 'engagement' && (ms === null || ms <= 0 || ms > MAX_ENGAGEMENT_MS)) return json({ error: 'Invalid ms' }, 400);
  let pageUrl: URL;
  try { pageUrl = new URL(String(body.url ?? '')); } catch { return json({ error: 'Invalid url' }, 400); }
  if (pageUrl.protocol !== 'https:' && pageUrl.protocol !== 'http:') return json({ error: 'Invalid url' }, 400);

  // Non-humans never become visits; their pageviews are only counted per class. GPC is read here and applied
  // after the decision is logged.
  const gpc = req.headers.get('sec-gpc') === '1';
  const ua = (req.headers.get('user-agent') ?? '').slice(0, 512);
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  if (isLikelyBot(ua)) {
    if (kind === 'pageview') {
      try { await countBot(supabase, key, String(body.siteId ?? ''), pageUrl, ua); } catch { /* counter only */ }
    }
    return skipped('bot');
  }

  const site = await resolveAggregateSite(supabase, key, String(body.siteId ?? ''), pageUrl);
  if (!site) return json({ error: 'Unknown or inactive key' }, 401);
  if (!site.aggregate_measurement) return skipped('disabled');

  const siteHost = normHost(site.domain ?? '');
  const host = normHost(pageUrl.hostname);
  if (!siteHost || !host || !ownsHost(siteHost, host)) return json({ error: 'Host does not belong to this site' }, 400);

  // The Worker hides the visitor's IP behind its own; the signed geo carries it (in transit only).
  const geo = await resolveGeo(req, { key: geoKey(), timeZone: body.tz });
  const jurisdiction = jurisdictionGate(supabase, 'aggregate-hit', site.id, Deno.env.get('JURISDICTION_ENFORCE'));
  const decide = () => jurisdiction.gate(() => ({
    visitor: visitorFrom(geo),
    purpose: kind === 'goal' ? 'conversion' : 'statistics',
    signals: signalsFrom(null, { trackerGate: [], gpcHeader: gpc }),
    technique: { storage: 'none', identifiers: 'none' },
  }));
  // GPC stays absolute whatever the rule says. Its decision is logged off the response path, and a
  // GPC hit never uses up the site's rate limit.
  if (gpc) { runShadow(decide()); return skipped('gpc'); }

  // Fail closed: an unavailable limiter must not become an unlimited one. Runs before the
  // decision log so a flood cannot inflate the counters.
  const { data: allowed, error: rlError } = await supabase.rpc('check_rate_limit', {
    p_key: `agg:${site.id}`, p_max_count: REQUESTS_PER_MINUTE, p_window_sec: 60,
  });
  if (rlError) return skipped('unavailable');
  if (allowed === false) return skipped('rate_limited');
  if (await decide()) return skipped('jurisdiction');

  // The salt of the site's current day, and the instant that day was read at. Every ingest call
  // passes that instant as p_now, so the day key, the salt day and the visitor-hash day are one day
  // even when the hit lands on a day boundary.
  const { data: saltRow, error: saltError } = await supabase.rpc('aggregate_site_salt', { p_site_id: site.id });
  const salt = saltRow?.salt;
  const at = saltRow?.at;
  if (saltError || typeof salt !== 'string' || !salt || typeof at !== 'string' || !at) {
    console.error('aggregate-hit: salt unavailable');
    return skipped('unavailable');
  }
  const hash = await visitorHash(salt, site.id, geo.ip ?? '', ua);

  const base = { p_site_id: site.id, p_hash: hash, p_path: cleanPath(pageUrl), p_device: deviceFromUA(ua), p_now: at };
  const noSource = { p_referrer_domain: '', p_utm_source: '', p_utm_medium: '', p_utm_campaign: '' };
  const ingest = async (args: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc('ingest_aggregate_hit', args);
    if (error) console.error('aggregate-hit: ingest failed:', error.message);
    return data;
  };
  // Goal conversions per country for per-country pixel readiness. Signed edge geo only: the
  // time-zone fallback is a guess and must not drive a per-country recommendation.
  const goalCountry = async (goalId: string) => {
    const { error } = await supabase.rpc('ingest_aggregate_goal_country',
      { p_site_id: site.id, p_country: geo.source === 'ip' ? geo.country : '', p_goal_id: goalId, p_now: at });
    if (error) console.error('aggregate-hit: goal country ingest failed:', error.message);
  };
  const goals = normalizeGoals(site.conversion_goals);

  if (kind === 'pageview') {
    const counted = await ingest({ ...base, p_kind: 'pageview', p_referrer_domain: referrerSource(body.referrer, siteHost),
      ...utmFrom(body.utm), p_goal_id: null, p_goal_name: null, p_value: null });
    // false = dropped as part of a burst of new direct visitors (likely a crawler). A page-visit
    // goal would otherwise create the visitor the burst filter just refused.
    if (counted === false) return skipped('burst');
    const { error: geoError } = await supabase.rpc('ingest_aggregate_country', { p_site_id: site.id, p_country: geo.country, p_now: at });
    if (geoError) console.error('aggregate-hit: country ingest failed:', geoError.message);
    for (const goal of matchPageVisitGoals(goals, pageUrl.href)) {
      const goalCounted = await ingest({ ...base, ...noSource, p_kind: 'goal', p_goal_id: goal.id, p_goal_name: goal.name, p_value: num(goal.value) });
      if (goalCounted !== false) await goalCountry(goal.id);
    }
    // Form goals only: the beacon matches submits by selector. No names or values leave here.
    return json({ goals: goals.filter((g) => g.type === 'form_submission').map((g) => ({ id: g.id, selector: g.selector.slice(0, 500) })) });
  }

  if (kind === 'engagement') {
    await ingest({ ...base, ...noSource, p_kind: 'engagement', p_goal_id: null, p_goal_name: null, p_value: Math.round(ms!) });
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const goal = typeof body.goalId === 'string'
    ? goals.find((g) => g.id === body.goalId && g.type === 'form_submission')
    : undefined;
  const fallback = fallbackGoal(body.formId, body.contentId, base.p_path);
  const goalId = goal ? goal.id : fallback.id;
  const goalCounted = await ingest({
    ...base, ...noSource, p_kind: 'goal',
    p_goal_id: goalId,
    p_goal_name: goal ? goal.name : fallback.name,
    p_value: goal ? num(goal.value) : num(body.value),
  });
  if (goalCounted !== false) await goalCountry(goalId);
  return new Response(null, { status: 204, headers: corsHeaders });
});
