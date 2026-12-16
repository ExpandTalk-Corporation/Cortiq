// Bing Webmaster Tools for one site. The API key is write-only from the browser: it is sent once
// to `connect`, checked against Bing, sealed into site_secrets (_shared/bing-key.ts) and never
// returned. Every action needs the caller's JWT and ownership of the site (verify_jwt alone is
// not enough: the browser key is the anon JWT).
//
//   { action: 'status',     site_id }          -> { connected }
//   { action: 'connect',    site_id, api_key } -> { connected: true }
//   { action: 'data',       site_id }          -> { searchPerformance, crawlStats }
//   { action: 'disconnect', site_id }          -> { connected: false }
//
// Bing's JSON API authenticates with the `apikey` query parameter. Only values Bing returns are
// passed on; nothing is estimated or filled in.

import { createClient } from '../_shared/supabase.ts';
import { bingConnected, loadBingKey, MAX_BING_KEY_LENGTH, removeBingKey, storeBingKey } from '../_shared/bing-key.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const BING_API = 'https://ssl.bing.com/webmaster/api.svc/json';

export function bingSiteUrl(domain: string): string {
  const d = domain.trim();
  if (/^https?:\/\//i.test(d)) return d.endsWith('/') ? d : `${d}/`;
  return `https://${d.replace(/\/+$/, '')}/`;
}

async function bingGet(method: string, apiKey: string, params: Record<string, string> = {}): Promise<unknown> {
  const qs = new URLSearchParams({ ...params, apikey: apiKey });
  const res = await fetch(`${BING_API}/${method}?${qs}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Bing ${method} returned ${res.status}`);
  const body = await res.json() as { d?: unknown };
  return body?.d ?? null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function searchPerformance(rows: unknown) {
  const list = Array.isArray(rows) ? (rows as Row[]) : [];
  const byQuery = new Map<string, { clicks: number; impressions: number }>();
  let clicks = 0;
  let impressions = 0;
  let positionWeight = 0;
  let positionImpr = 0;
  for (const r of list) {
    const c = num(r.Clicks) ?? 0;
    const i = num(r.Impressions) ?? 0;
    clicks += c;
    impressions += i;
    const pos = num(r.AvgImpressionPosition);
    if (pos !== null && pos > 0 && i > 0) {
      positionWeight += pos * i;
      positionImpr += i;
    }
    if (typeof r.Query === 'string' && r.Query) {
      const q = byQuery.get(r.Query) ?? { clicks: 0, impressions: 0 };
      q.clicks += c;
      q.impressions += i;
      byQuery.set(r.Query, q);
    }
  }
  const topQueries = [...byQuery.entries()]
    .map(([query, v]) => ({ query, ...v }))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .slice(0, 10);
  return {
    totalClicks: clicks,
    totalImpressions: impressions,
    averageCTR: impressions > 0 ? +((clicks / impressions) * 100).toFixed(2) : null,
    averagePosition: positionImpr > 0 ? +(positionWeight / positionImpr).toFixed(1) : null,
    topQueries,
  };
}

function crawlStats(rows: unknown) {
  const list = Array.isArray(rows) ? (rows as Row[]) : [];
  const latest = list[list.length - 1] ?? null;
  return {
    days: list.length,
    crawledPages: list.reduce((s, r) => s + (num(r.CrawledPages) ?? 0), 0),
    crawlErrors: list.reduce((s, r) => s + (num(r.CrawlErrors) ?? 0), 0),
    inIndex: latest ? num(latest.InIndex) : null,
    blockedByRobotsTxt: latest ? num(latest.BlockedByRobotsTxt) : null,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'Unauthorized' }, 401);

    const body = await req.json().catch(() => ({})) as { action?: string; site_id?: string; api_key?: string };
    const siteId = typeof body.site_id === 'string' ? body.site_id : '';
    const action = body.action ?? '';
    if (!siteId || !['status', 'connect', 'data', 'disconnect'].includes(action)) {
      return json({ error: 'site_id and a valid action are required' }, 400);
    }

    const { data: site } = await userClient
      .from('sites')
      .select('id, domain')
      .eq('id', siteId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (!site) return json({ error: 'Site not found or access denied' }, 403);

    const service = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const siteUrl = bingSiteUrl(String(site.domain ?? ''));

    if (action === 'status') return json({ connected: await bingConnected(service, siteId) });

    if (action === 'disconnect') {
      try {
        await removeBingKey(service, siteId);
      } catch {
        return json({ error: 'Could not disconnect Bing' }, 500);
      }
      return json({ connected: false });
    }

    if (action === 'connect') {
      const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
      if (!apiKey || apiKey.length > MAX_BING_KEY_LENGTH || /\s/.test(apiKey)) {
        return json({ error: 'A Bing Webmaster Tools API key is required' }, 400);
      }
      let sites: unknown;
      try {
        sites = await bingGet('GetUserSites', apiKey);
      } catch {
        return json({ error: 'Bing did not accept the API key' }, 400);
      }
      const verified = Array.isArray(sites) && (sites as Row[]).some((s) =>
        typeof s.Url === 'string' && bingSiteUrl(s.Url).toLowerCase() === siteUrl.toLowerCase() && s.IsVerified !== false
      );
      if (!verified) return json({ error: `${siteUrl} is not a verified site in this Bing Webmaster Tools account` }, 400);
      try {
        await storeBingKey(service, siteId, apiKey);
      } catch {
        return json({ error: 'Could not save the Bing key' }, 500);
      }
      return json({ connected: true });
    }

    // action === 'data'
    const apiKey = await loadBingKey(service, siteId);
    if (!apiKey) return json({ error: 'Bing is not connected for this site' }, 404);
    const [queries, crawl] = await Promise.allSettled([
      bingGet('GetQueryStats', apiKey, { siteUrl }),
      bingGet('GetCrawlStats', apiKey, { siteUrl }),
    ]);
    if (queries.status === 'rejected' && crawl.status === 'rejected') {
      return json({ error: 'Could not fetch data from Bing Webmaster Tools' }, 502);
    }
    return json({
      siteUrl,
      searchPerformance: queries.status === 'fulfilled' ? searchPerformance(queries.value) : null,
      crawlStats: crawl.status === 'fulfilled' ? crawlStats(crawl.value) : null,
    });
  } catch {
    return json({ error: 'Bing request failed' }, 500);
  }
});
