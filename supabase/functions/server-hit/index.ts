/**
 * server-hit — server-side AI agent measurement (no client code, no device access).
 *
 * Called by adapters running on the customer's own server or edge (public/cortiq-server.mjs
 * for Next.js / Vercel / Netlify / Node, public/cloudflare-worker.js, the WordPress plugin,
 * or any backend via plain HTTP). The adapter forwards only:
 *   - requests whose User-Agent looks like a bot/agent,
 *   - fetches of /robots.txt, /llms.txt, /llms-full.txt,
 *   - hits on the hidden honeypot link (/cortiq-trap/…) in the server-rendered HTML,
 * with the client IP already truncated (/24 IPv4, /48 IPv6). Ordinary human requests are
 * never sent. Everything here comes from the HTTP request the customer's server received
 * anyway, so nothing reads or stores anything on the visitor's device (LEK 9:28 / ePrivacy
 * Art. 5.3 not engaged). The rows are still personal data under GDPR (truncated IP, UA):
 * truncated again here, cleared after 30 days by run_data_retention().
 *
 * Auth: the site's tracking key (sites.tracking_id: "tk_…", or the older base64 format) as
 * Bearer token or x-cortiq-key.
 * That key is also present in the browser snippet, so every hit's host must be the site's
 * own domain or a subdomain of it, and writes are rate-limited per site (fail closed).
 *
 * Body: { hits: [{ url, userAgent, method?, status?, referrer?, ip?, country?, region?, gpc? }] }  (max 25, ≤ 64 KB)
 *
 * Objection (GDPR art. 21(5)): the bundled adapters (5.5.20+) do not send a request that carries
 * `Sec-GPC: 1`. A hit that still arrives with `gpc: true` (an own integration or an older adapter build)
 * is counted with the ignored hits and nothing is stored. No field = no objection.
 * Honeypot hits from user agents the registry does not classify are kept as a count/signal only:
 * no IP, user agent, country/region or referrer.
 */
import { createClient } from "../_shared/supabase.ts";
import { anonymizeIP } from "../_shared/ip.ts";
import { classifyBot, isCortiqProbe, storedBotCategory } from "../_shared/ai-bot-registry.ts";
import { normHost, ownsHost } from "../_shared/site-host.ts";
import { findCompanyByAccountKey } from "../_shared/account-key.ts";
import { normalizeGeoClaims } from "../_shared/geo-token.js";
import { jurisdictionGate, runShadow, signalsFrom } from "../_shared/jurisdiction-edge.ts";

export { normHost };

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-cortiq-key, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_HITS = 25;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_HOSTS_PER_BATCH = 3;
// Requests per site per minute. Adapters send one hit per request, so this caps forged
// rows at MAX_HITS × this per minute even with the public key.
const REQUESTS_PER_MINUTE = 600;
const TRAP_PREFIX = '/cortiq-trap';

type Signal = 'request' | 'robots_txt' | 'llms_txt' | 'honeypot';

export function signalForPath(pathname: string): Signal {
  const p = pathname.toLowerCase();
  if (p === '/robots.txt') return 'robots_txt';
  if (p === '/llms.txt' || p === '/llms-full.txt') return 'llms_txt';
  if (p === TRAP_PREFIX || p.startsWith(TRAP_PREFIX + '/')) return 'honeypot';
  return 'request';
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extra } });
}

function readKey(req: Request): string {
  const auth = req.headers.get('authorization') ?? '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  return bearer || (req.headers.get('x-cortiq-key') ?? '').trim();
}

const clip = (v: unknown, n: number) => (typeof v === 'string' && v ? v.slice(0, n) : null);

/** Origin + path of a referrer; query strings can carry tokens, emails or search terms. */
function cleanReferrer(v: unknown): string | null {
  const r = clip(v, 2048);
  if (!r) return null;
  try { const u = new URL(r); return (u.origin + u.pathname).slice(0, 1024); } catch { return null; }
}

/** What a rejected key looked like, for the log: prefix and length only, never the key. */
function keyShape(key: string) {
  return { keyPrefix: key.startsWith('tk_') ? 'tk_' : key ? 'other' : 'none', keyLength: key.length };
}

/** Host of the first hit, for the log and the account-key lookup. */
function hitHost(hits: unknown[]): string | null {
  // deno-lint-ignore no-explicit-any
  const u = (hits[0] as any)?.url;
  try { return typeof u === 'string' ? normHost(new URL(u).hostname) || null : null; } catch { return null; }
}

type SiteRow = { id: string; is_active: boolean | null; domain: string | null; user_id?: string };

// The site key (sites.tracking_id) is the normal credential. Older WordPress installs keep the account key in
// the plugin's Tracking ID field: it is accepted like in aggregate-hit, and the site is the owner's site for the
// first hit's host (resolve_site_by_domain). Every hit is still checked against that site's host below.
// deno-lint-ignore no-explicit-any
async function resolveSite(supabase: any, key: string, hits: unknown[]): Promise<{ site: SiteRow } | { reason: string }> {
  const { data: byKey } = await supabase.from('sites').select('id, is_active, domain').eq('tracking_id', key).maybeSingle();
  if (byKey) return byKey.is_active === false ? { reason: 'inactive_site' } : { site: byKey };
  const company = await findCompanyByAccountKey<{ id: string; is_active: boolean }>(supabase, key, 'id, is_active');
  if (!company) return { reason: 'unknown_key' };
  if (company.is_active === false) return { reason: 'inactive_account' };
  const host = hitHost(hits);
  if (!host) return { reason: 'account_key_no_host' };
  const { data: siteId } = await supabase.rpc('resolve_site_by_domain', { p_url: `https://${host}` });
  if (!siteId) return { reason: 'account_key_unknown_host' };
  const { data: site } = await supabase.from('sites').select('id, is_active, domain, user_id').eq('id', siteId as string).maybeSingle();
  if (!site || site.user_id !== company.id) return { reason: 'account_key_other_owner' };
  return site.is_active === false ? { reason: 'inactive_site' } : { site };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const key = readKey(req);
  // tk_ + 32 hex for new sites; older sites have a 44-char base64 key.
  if (!/^[A-Za-z0-9+/=_-]{20,128}$/.test(key)) {
    console.warn('server-hit 401', JSON.stringify({ reason: 'malformed_key', ...keyShape(key) }));
    return json({ error: 'Missing or malformed site key' }, 401);
  }
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ error: 'Body too large' }, 413);

  let body: { hits?: unknown };
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const hits = Array.isArray(body?.hits) ? body.hits.slice(0, MAX_HITS) : null;
  if (!hits) return json({ error: 'Body must be { hits: [...] }' }, 400);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const resolved = await resolveSite(supabase, key, hits);
  if ('reason' in resolved) {
    console.warn('server-hit 401', JSON.stringify({ reason: resolved.reason, ...keyShape(key), host: hitHost(hits) }));
    return json({ error: 'Unknown or inactive site key' }, 401);
  }
  const site = resolved.site;
  const siteHost = normHost(site.domain ?? '');
  if (!siteHost) return json({ error: 'Site has no domain configured' }, 422);

  // Fail closed: this endpoint writes on a public key, so an unavailable limiter must not
  // turn into an unlimited one.
  const { data: allowed, error: rlError } = await supabase.rpc('check_rate_limit', {
    p_key: `serverhit:${site.id}`, p_max_count: REQUESTS_PER_MINUTE, p_window_sec: 60,
  });
  if (rlError) return json({ error: 'Rate limiter unavailable' }, 503, { 'Retry-After': '30' });
  if (allowed === false) return json({ error: 'Rate limit exceeded' }, 429, { 'Retry-After': '60' });

  // Ownership is checked against THIS key's site (its domain or a subdomain), not a global
  // domain lookup — duplicate domains on other sites can't steal or block the hits.
  const hosts = new Set<string>();

  const rows: Record<string, unknown>[] = [];
  // The answer the adapter saw (shown next to the UA probe); anything that is not an HTTP status is dropped.
  const httpStatus = (v: unknown) => (Number.isInteger(v) && (v as number) >= 100 && (v as number) <= 599 ? v as number : null);
  let ignored = 0, rejected = 0, objected = 0;
  for (const raw of hits as Record<string, unknown>[]) {
    let url: URL;
    try { url = new URL(String(raw?.url ?? '')); } catch { rejected++; continue; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') { rejected++; continue; }
    const host = normHost(url.hostname);
    if (!host || !ownsHost(siteHost, host)) { rejected++; continue; }
    hosts.add(host);
    if (hosts.size > MAX_HOSTS_PER_BATCH) return json({ error: 'Too many hosts in one batch' }, 400);

    const ua = clip(raw.userAgent, 512) ?? '';
    // CortIQ's own UA probe (AI Visibility audit) is not a visit by the bot it imitates.
    if (isCortiqProbe(ua)) { ignored++; continue; }
    const signal = signalForPath(url.pathname);
    const bot = classifyBot(ua);
    // Store registry-classified AI bots, and anyone following the honeypot link
    // (a hidden, robots.txt-disallowed URL no human navigates to).
    if (!bot.registryMatch && signal !== 'honeypot') { ignored++; continue; }
    // The visitor objected (Sec-GPC: 1 forwarded by an own integration or older adapter): store nothing.
    if (raw.gpc === true) { ignored++; objected++; continue; }

    // An unclassified honeypot visitor may be a person: keep only that the trap was hit.
    const signalOnly = !bot.registryMatch;
    const g = signalOnly ? { c: null, r: null } : normalizeGeoClaims({ c: typeof raw.country === 'string' ? raw.country.toUpperCase() : null, r: typeof raw.region === 'string' ? raw.region.toUpperCase() : null, ip: null });

    rows.push({
      site_id: site.id,
      bot_type: bot.botType,
      bot_name: bot.registryMatch ? bot.botName : (bot.botName === 'Unknown Bot' ? 'Honeypot visitor' : bot.botName),
      user_agent: signalOnly ? null : (ua || null),
      url: url.origin + url.pathname,
      referrer: signalOnly ? null : cleanReferrer(raw.referrer),
      ip_address: signalOnly ? null : anonymizeIP(clip(raw.ip, 64)),
      js_executed: false,
      probe_triggered: signal === 'honeypot',
      // Only registry bots get a category; the generic fallback would mislabel an unknown
      // honeypot visitor as a citation crawler.
      request_type: bot.registryMatch ? (bot.botCategory ?? 'unknown') : 'unknown',
      bot_category: storedBotCategory(bot),
      source: 'server_log',
      // The ai_bot_traffic merge trigger folds this into a row another channel already stored
      // for the same request (migration 20261231200005).
      seen_by: ['server_hit'],
      server_signal: signal,
      country_code: g.c,
      region_code: g.r,
      status_code: httpStatus(raw.status),
    });
  }

  // One decision per batch (plus one for objected hits). Adapter geo is unsigned, so the engine judges
  // by the site's markets.
  const jurisdiction = jurisdictionGate(supabase, 'server-hit', site.id, Deno.env.get('JURISDICTION_ENFORCE'));
  const decide = (gpcHeader: boolean, count: number) => jurisdiction.gate(() => ({
    visitor: { country: null, region: null, geoSource: 'adapter' },
    purpose: 'agent_measurement',
    signals: signalsFrom(null, { trackerGate: [], gpcHeader }),
    technique: { storage: 'none', identifiers: 'none' },
  }), count);
  // Objected hits are already skipped; their decision is only logged.
  if (objected > 0) runShadow(decide(true, objected));

  if (rows.length > 0) {
    const drop = await decide(false, rows.length);
    if (drop) return json({ accepted: hits.length, stored: 0, ignored, rejected, skipped: 'jurisdiction' });
    const { error } = await supabase.from('ai_bot_traffic').insert(rows);
    if (error) {
      console.error('server-hit insert failed:', error.message);
      return json({ error: 'Store failed' }, 500);
    }
  }
  return json({ accepted: hits.length, stored: rows.length, ignored, rejected });
});
