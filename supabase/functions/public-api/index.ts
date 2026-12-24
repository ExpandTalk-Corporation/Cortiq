import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from '../_shared/supabase.ts';
import { authenticate } from '../_shared/mcp/principal.ts';
import { consumeRateLimit } from '../_shared/mcp/rate-limit.ts';
import { mintClient } from '../_shared/mcp/mint.ts';
import { urlPath } from '../_shared/mcp/privacy.ts';
import { readAll } from '../_shared/read-all.ts';
import { SMALL_COUNT_MIN } from '../_shared/mcp/small-counts.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

/**
 * Log API usage. Argument names kept exactly as today (shared RPC with mcp-server/sentrisk-api).
 */
async function logUsage(
  apiKeyId: string,
  endpoint: string,
  method: string,
  statusCode: number,
  responseTimeMs: number,
  requestIp: string | null,
  userAgent: string,
  supabase: any
) {
  await supabase.rpc('log_api_usage', {
    p_api_key_id: apiKeyId,
    p_endpoint: endpoint,
    p_method: method,
    p_status_code: statusCode,
    p_response_time_ms: responseTimeMs,
    p_request_ip: requestIp,
    p_user_agent: userAgent
  });
}

/**
 * Parse query parameters
 */
function getQueryParams(url: string): Record<string, string> {
  const params: Record<string, string> = {};
  const urlObj = new URL(url);
  urlObj.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  return params;
}

/**
 * Convert data to CSV format
 */
function convertToCSV(data: any[]): string {
  if (!data || data.length === 0) {
    return '';
  }

  const headers = Object.keys(data[0]);
  const csvRows = [
    headers.join(','),
    ...data.map(row =>
      headers.map(header => {
        const value = row[header];
        // Escape commas and quotes
        if (typeof value === 'string' && (value.includes(',') || value.includes('"'))) {
          return `"${value.replace(/"/g, '""')}"`;
        }
        return value;
      }).join(',')
    )
  ];

  return csvRows.join('\n');
}

/**
 * Output privacy (M8, same rules as the MCP tools in _shared/mcp/privacy.ts): page URLs become masked paths,
 * referrers become a hostname, and no session id or element selector leaves the API.
 */
function referrerHost(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return new URL(raw.trim()).hostname || null;
  } catch {
    return /^[a-z0-9.-]+$/i.test(raw.trim()) ? raw.trim().toLowerCase() : null;   // already a bare host
  }
}
const pathOrNull = (raw: unknown) => (typeof raw === 'string' && raw.trim() ? urlPath(raw) : null);

/**
 * Hosted Supabase caps every PostgREST response at 1,000 rows (max_rows), so
 * `limit` is clamped to 1..1000. Use `offset` to page through larger ranges.
 */
const MAX_LIMIT = 1000;

function getWindow(params: Record<string, string>) {
  const dateFrom = params.date_from || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const dateTo = params.date_to || new Date().toISOString();
  const rawLimit = parseInt(params.limit || String(MAX_LIMIT), 10);
  const rawOffset = parseInt(params.offset || '0', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), MAX_LIMIT) : MAX_LIMIT;
  const offset = Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0;
  return { dateFrom, dateTo, limit, offset };
}

/**
 * GET /sites - The site this API key is scoped to (always principal.primarySiteId).
 * API keys are site-scoped (api_keys.site_id); the sites table has no company_id column.
 */
async function handleGetSites(siteId: string, supabase: any) {
  const { data, error } = await supabase
    .from('sites')
    .select('id, domain, name:site_name, created_at, is_active')
    .eq('id', siteId);

  if (error) throw error;
  return data;
}

/**
 * GET /sites/{id}/visits - Sessions (tracking_sessions). IP, raw user agent and session id are not exposed;
 * referrer and referrer_url are hostnames only.
 */
async function handleGetVisits(siteId: string, params: Record<string, string>, supabase: any) {
  const { dateFrom, dateTo, limit, offset } = getWindow(params);
  const { data, error } = await supabase
    .from('tracking_sessions')
    .select('id, site_id, started_at, last_activity, duration_seconds, page_views, device_type, browser, os, referrer, referrer_url, utm_source, utm_medium, utm_campaign, utm_term, utm_content, screen_width, screen_height, viewport_width, viewport_height')
    .eq('site_id', siteId)
    .gte('started_at', dateFrom)
    .lte('started_at', dateTo)
    .order('started_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw error;
  return (data ?? []).map((r: any) => ({ ...r, referrer: referrerHost(r.referrer), referrer_url: referrerHost(r.referrer_url) }));
}

/**
 * GET /sites/{id}/pages - Page views (page_views). url is a masked path, referrer a hostname, no session id.
 */
async function handleGetPages(siteId: string, params: Record<string, string>, supabase: any) {
  const { dateFrom, dateTo, limit, offset } = getWindow(params);
  const { data, error } = await supabase
    .from('page_views')
    .select('id, site_id, url, title, referrer, time_on_page, scroll_depth, exit_page, is_conversion_page, viewed_at')
    .eq('site_id', siteId)
    .gte('viewed_at', dateFrom)
    .lte('viewed_at', dateTo)
    .order('viewed_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw error;
  return (data ?? []).map((r: any) => ({ ...r, url: urlPath(r.url), referrer: referrerHost(r.referrer) }));
}

/**
 * GET /sites/{id}/referrers - Sessions with a referrer, aggregated by referrer hostname.
 * Counts every session in the window, read in pages.
 */
async function handleGetReferrers(siteId: string, params: Record<string, string>, supabase: any) {
  const { dateFrom, dateTo } = getWindow(params);
  const { data, error } = await readAll(() => supabase
    .from('tracking_sessions')
    .select('referrer_url')
    .eq('site_id', siteId)
    .gte('started_at', dateFrom)
    .lte('started_at', dateTo)
    .not('referrer_url', 'is', null));

  if (error) throw error;

  const referrersMap = new Map<string, number>();
  (data ?? []).forEach((row: any) => {
    let domain = 'unknown';
    try {
      domain = new URL(row.referrer_url).hostname || 'unknown';
    } catch {
      // referrer_url is not a parseable URL
    }
    referrersMap.set(domain, (referrersMap.get(domain) || 0) + 1);
  });

  // Same small-count rule as the MCP tools (_shared/mcp/small-counts.ts): a hostname with fewer than
  // SMALL_COUNT_MIN sessions is left out.
  return Array.from(referrersMap.entries())
    .filter(([, count]) => count >= SMALL_COUNT_MIN)
    .map(([domain, count]) => ({ domain, visits: count }))
    .sort((a, b) => b.visits - a.visits);
}

/**
 * GET /sites/{id}/agents - AI agent sessions (ai_agent_sessions). Device fingerprint and session id are not
 * exposed; conversion_page and exit_page are masked paths.
 */
async function handleGetAgents(siteId: string, params: Record<string, string>, supabase: any) {
  const { dateFrom, dateTo, limit, offset } = getWindow(params);
  const { data, error } = await supabase
    .from('ai_agent_sessions')
    .select('id, site_id, bot_type, bot_name, browser_type, is_visual_browser, started_at, last_activity_at, total_requests, total_pages_viewed, total_assets_loaded, reached_conversion, conversion_page, conversion_at, exit_page')
    .eq('site_id', siteId)
    .gte('started_at', dateFrom)
    .lte('started_at', dateTo)
    .order('started_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw error;
  return (data ?? []).map((r: any) => ({ ...r, conversion_page: pathOrNull(r.conversion_page), exit_page: pathOrNull(r.exit_page) }));
}

/**
 * GET /sites/{id}/conversions - Conversion events. Form data, hashed email, session id and element selector are
 * not exposed.
 */
async function handleGetConversions(siteId: string, params: Record<string, string>, supabase: any) {
  const { dateFrom, dateTo, limit, offset } = getWindow(params);
  const { data, error } = await supabase
    .from('conversion_events')
    .select('id, site_id, page_view_id, event_type, event_name, event_value, lead_quality, quality_value, upload_status, created_at')
    .eq('site_id', siteId)
    .gte('created_at', dateFrom)
    .lte('created_at', dateTo)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw error;
  return data;
}

/**
 * GET /sites/{id}/heatmaps - Click/scroll heatmap points (heatmap_data). IP and element selector are not exposed;
 * url is a masked path. page_url still filters on the full stored URL.
 */
async function handleGetHeatmaps(siteId: string, params: Record<string, string>, supabase: any) {
  const { dateFrom, dateTo, limit, offset } = getWindow(params);

  let query = supabase
    .from('heatmap_data')
    .select('id, site_id, url, interaction_type, device_type, x_coordinate, y_coordinate, grid_x, grid_y, viewport_width, viewport_height, created_at')
    .eq('site_id', siteId)
    .gte('created_at', dateFrom)
    .lte('created_at', dateTo);

  if (params.page_url) {
    query = query.eq('url', params.page_url);
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw error;
  return (data ?? []).map((r: any) => ({ ...r, url: urlPath(r.url) }));
}

/**
 * Resolve the route segments from the pathname after the function name.
 * Supabase passes the pathname WITH the function name (e.g. "/public-api/sites/s1/pages"), so
 * strip an optional "functions/v1" prefix, the "public-api" segment, and an optional legacy
 * "api/v1" (or "v1") prefix. What remains is the documented route shape: ["sites"] for
 * GET /sites, or ["sites", siteId, resource] for GET /sites/{siteId}/{resource}.
 */
function resolveRoute(pathname: string): string[] {
  let parts = pathname.split('/').filter(p => p);
  if (parts[0] === 'functions' && parts[1] === 'v1') parts = parts.slice(2);
  if (parts[0] === 'public-api') parts = parts.slice(1);
  if (parts[0] === 'api' && parts[1] === 'v1') parts = parts.slice(2);
  else if (parts[0] === 'v1') parts = parts.slice(1);
  return parts;
}

const RECORD_RESOURCES = new Set(['visits', 'pages', 'agents', 'conversions', 'heatmaps']);

function json(status: number, body: Record<string, unknown>, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extraHeaders }
  });
}

/**
 * Main request handler
 */
serve(async (req) => {
  const startTime = Date.now();

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== 'GET') {
    return json(405, { error: 'Method not allowed' }, { 'Allow': 'GET, OPTIONS' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  // Key check, rate limit and usage log only. Customer data is read through `reads` below.
  const service = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

  try {
    // Shared MCP key auth (spec §5.1–5.2): Bearer-only, no x-api-key fallback.
    const auth = await authenticate(req, service);
    if ('error' in auth) {
      return json(
        auth.error === 'auth_unavailable' ? 503 : 401,
        { error: auth.error === 'auth_unavailable' ? 'Service unavailable' : 'Invalid or missing API key' }
      );
    }
    const { principal } = auth;

    if (!principal.permissions.has('analytics:read')) {
      return json(403, { error: 'Forbidden' });
    }

    // Atomic, fail-closed rate limit (spec §5.3) in place of the old check_rate_limit read-then-log.
    const rate = await consumeRateLimit(service, principal.keyId, 1, principal.rateLimit);
    if (rate === 'rate_limited') {
      return json(429, { error: 'Rate limit exceeded', retry_after: 3600 }, {
        'X-RateLimit-Limit': principal.rateLimit.toString(),
        'Retry-After': '3600'
      });
    }
    if (rate !== 'ok') {
      return json(503, { error: 'Service unavailable' });
    }

    // Parse URL and route. The site always comes from the key (principal.primarySiteId); the
    // {siteId} path segment and an explicit ?site_id= must both agree with it, or the request
    // is rejected — never silently rescoped, never echoed back in the error.
    const url = new URL(req.url);
    const params = getQueryParams(req.url);
    const format = params.format || 'json';

    if (params.site_id !== undefined && params.site_id !== principal.primarySiteId) {
      return json(403, { error: 'Forbidden' });
    }

    const pathParts = resolveRoute(url.pathname);
    const endpoint = url.pathname;

    // Same per-request credential as the MCP tools (_shared/mcp/mint.ts): the database limits it to the key's site and
    // to reading. No fallback to the service role.
    const access = await mintClient({ service, secret: Deno.env.get('MCP_JWT_SECRET'), url: supabaseUrl,
      anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '', create: createClient }, principal.keyId, principal.primarySiteId);
    if ('error' in access) {
      return access.error === 'mint_refused' ? json(403, { error: 'Forbidden' }) : json(503, { error: 'Service unavailable' });
    }
    const reads = access.client;

    let data: any;
    if (pathParts.length === 1 && pathParts[0] === 'sites') {
      data = await handleGetSites(principal.primarySiteId, reads);
    } else if (pathParts.length === 3 && pathParts[0] === 'sites') {
      // pathParts[1] (the path's {siteId}) is used only for this comparison — every handler
      // below is always called with principal.primarySiteId, never the path segment.
      if (pathParts[1] !== principal.primarySiteId) {
        return json(403, { error: 'Forbidden' });
      }
      const resource = pathParts[2];
      // One row per session, page view, agent session, conversion or click cannot be suppressed like a group, so
      // these need records:read, which dashboard-created keys never get (MCP spec §5.5).
      if (RECORD_RESOURCES.has(resource) && !principal.permissions.has('records:read')) {
        return json(403, { error: 'Forbidden', reason: 'records_read_required' });
      }

      switch (resource) {
        case 'visits':
          data = await handleGetVisits(principal.primarySiteId, params, reads);
          break;
        case 'pages':
          data = await handleGetPages(principal.primarySiteId, params, reads);
          break;
        case 'referrers':
          data = await handleGetReferrers(principal.primarySiteId, params, reads);
          break;
        case 'agents':
          data = await handleGetAgents(principal.primarySiteId, params, reads);
          break;
        case 'conversions':
          data = await handleGetConversions(principal.primarySiteId, params, reads);
          break;
        case 'heatmaps':
          data = await handleGetHeatmaps(principal.primarySiteId, params, reads);
          break;
        default:
          return json(404, { error: 'Unknown resource' });
      }
    } else {
      return json(404, { error: 'Unknown resource' });
    }

    // Log usage. Every authenticated request that passes the permission check consumes
    // rate-limit quota (even if it later 404s or fails); only successful (2xx) requests are
    // logged here via log_api_usage.
    const responseTime = Date.now() - startTime;
    const requestIp = null;                                   // M8: the raw x-forwarded-for is never stored
    const userAgent = req.headers.get('user-agent') || 'unknown';

    await logUsage(
      principal.keyId,
      endpoint,
      req.method,
      200,
      responseTime,
      requestIp,
      userAgent,
      service
    );

    const commonHeaders = {
      ...corsHeaders,
      'X-RateLimit-Limit': principal.rateLimit.toString(),
      'X-Response-Time': responseTime.toString()
    };

    // Format response
    if (format === 'csv') {
      const csv = convertToCSV(data);
      return new Response(csv, {
        headers: {
          ...commonHeaders,
          'Content-Type': 'text/csv',
          'Content-Disposition': `attachment; filename="cortiq-data-${Date.now()}.csv"`
        }
      });
    }

    return new Response(JSON.stringify(data), {
      headers: { ...commonHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error('Public API error:', error);
    return json(500, { error: 'Internal server error' });
  }
});
