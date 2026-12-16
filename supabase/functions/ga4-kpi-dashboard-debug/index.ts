import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "../_shared/supabase.ts";
import { requirePlatformAdmin } from "../_shared/site-access.ts";
import {
  GA4Error, GA4_ERROR_MESSAGES, type GA4ErrorCode, inGA4Bounds, parseServiceAccount, upstreamError,
} from "../_shared/ga4-guard.ts";
import { validRange } from "../_shared/report-range.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type Step =
  | "parse_request" | "validate_input" | "authorize" | "init_supabase" | "load_site" | "check_site_ga4"
  | "get_service_key" | "get_access_token" | "fetch_sections" | "format_response";

type SectionKey = "overall" | "channels" | "paid" | "social" | "ai" | "newsletter" | "newsletter_events";

const DEFAULT_SECTIONS: SectionKey[] = ["overall","channels","paid","social","ai","newsletter","newsletter_events"];
const SECTION_TIMEOUT_MS = 6000; // justera vid behov
const TOKEN_TIMEOUT_MS = 6000;

function isUUID(v?: string): boolean {
  return !!v && /^[0-9a-fA-F-]{36}$/.test(v);
}
function iso(d = new Date()) { return d.toISOString(); }

function ok(body: unknown, debugId: string, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "X-Debug-Id": debugId },
  });
}

/**
 * Platform admins only. Failures carry the step, a fixed error code, the HTTP status and Google's
 * status word, never Google's response body, request bodies or site settings.
 */
type Upstream = { httpStatus: number; googleStatus: string | null };
function fail(debugId: string, step: Step, status: number, code: GA4ErrorCode | "unauthorized", upstream?: Upstream) {
  const message = code === "unauthorized" ? "Unauthorized" : GA4_ERROR_MESSAGES[code];
  return ok({ ok: false, debugId, error: { step, status, code, message, ...(upstream ? { upstream } : {}) } }, debugId, status);
}

function withTimeout<T>(p: Promise<T>, ms: number, tag: string): Promise<T> {
  const t = new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`Timeout after ${ms}ms @${tag}`)), ms));
  return Promise.race([p, t]);
}

function str2ab(str: string) {
  const buf = new ArrayBuffer(str.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < str.length; i++) view[i] = str.charCodeAt(i);
  return buf;
}

async function getGoogleAccessToken(serviceAccountKey: string | undefined) {
  const key = parseServiceAccount(serviceAccountKey);
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now,
  };
  const header = { alg: "RS256", typ: "JWT" };
  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const unsigned = `${headerB64}.${payloadB64}`;

  const pk = (key.private_key as string).replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    str2ab(atob(pk)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, new TextEncoder().encode(unsigned));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const jwt = `${unsigned}.${sigB64}`;

  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  if (!resp.ok) {
    const err = await upstreamError(resp, "ga4-kpi-dashboard-debug token");
    const authErr = new GA4Error("ga4_auth_failed", 502);
    authErr.upstream = err.upstream;
    throw authErr;
  }
  const json = await resp.json();
  if (!json?.access_token) throw new GA4Error("ga4_auth_failed", 502);
  return json.access_token as string;
}

// ---------- GA4 Request Builders ----------
function dr(startDate: string, endDate: string, comparisonStart?: string, comparisonEnd?: string) {
  const arr: any[] = [{ startDate, endDate }];
  if (comparisonStart && comparisonEnd) arr.push({ startDate: comparisonStart, endDate: comparisonEnd });
  return arr;
}

function rq_overall(p: string, s: string, e: string, cs?: string, ce?: string) {
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "deviceCategory" }],
    metrics: [
      { name: "sessions" }, { name: "activeUsers" }, { name: "newUsers" },
      { name: "screenPageViews" }, { name: "averageSessionDuration" },
      { name: "bounceRate" }, { name: "screenPageViewsPerSession" },
      { name: "conversions" }, { name: "totalRevenue" }, { name: "purchaseRevenue" },
    ],
  };
}

function rq_channels(p: string, s: string, e: string, cs?: string, ce?: string) {
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "sessionSource" }, { name: "sessionMedium" }, { name: "deviceCategory" }],
    metrics: [
      { name: "sessions" }, { name: "activeUsers" }, { name: "conversions" },
      { name: "totalRevenue" }, { name: "bounceRate" }, { name: "averageSessionDuration" },
    ],
    dimensionFilter: {
      orGroup: {
        expressions: ["organic","(none)","referral"].map(v => ({
          filter: { fieldName: "sessionMedium", stringFilter: { matchType: "EXACT", value: v } }
        })),
      },
    },
  };
}

function rq_paid(p: string, s: string, e: string, cs?: string, ce?: string) {
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "sessionSource" }, { name: "sessionMedium" }, { name: "sessionCampaignName" }],
    metrics: [
      { name: "sessions" }, { name: "activeUsers" }, { name: "conversions" },
      { name: "totalRevenue" }, { name: "advertiserAdCost" },
      { name: "advertiserAdClicks" }, { name: "advertiserAdImpressions" },
    ],
    dimensionFilter: {
      orGroup: {
        expressions: ["cpc","ppc","paid-social","display"].map(v => ({
          filter: { fieldName: "sessionMedium", stringFilter: { matchType: "EXACT", value: v } }
        })),
      },
    },
  };
}

function rq_social(p: string, s: string, e: string, cs?: string, ce?: string) {
  const sources = ["facebook","instagram","linkedin","twitter","youtube","tiktok"];
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "sessionSource" }, { name: "sessionMedium" }],
    metrics: [
      { name: "sessions" }, { name: "activeUsers" }, { name: "conversions" },
      { name: "totalRevenue" }, { name: "bounceRate" }, { name: "averageSessionDuration" },
    ],
    dimensionFilter: {
      orGroup: {
        expressions: sources.map(v => ({
          filter: { fieldName: "sessionSource", stringFilter: { matchType: "CONTAINS", value: v } }
        })),
      },
    },
  };
}

function rq_ai(p: string, s: string, e: string, cs?: string, ce?: string) {
  const engines = ["chatgpt","perplexity","claude","gemini","copilot","you.com","poe"];
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "sessionSource" }, { name: "landingPage" }],
    metrics: [
      { name: "sessions" }, { name: "activeUsers" }, { name: "conversions" },
      { name: "totalRevenue" }, { name: "bounceRate" }, { name: "averageSessionDuration" },
      { name: "screenPageViewsPerSession" },
    ],
    dimensionFilter: {
      orGroup: {
        expressions: engines.map(v => ({
          filter: { fieldName: "sessionSource", stringFilter: { matchType: "CONTAINS", value: v } }
        })),
      },
    },
  };
}

function rq_newsletter(p: string, s: string, e: string, cs?: string, ce?: string) {
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "sessionSource" }, { name: "sessionCampaignName" }],
    metrics: [{ name: "sessions" }, { name: "activeUsers" }, { name: "conversions" }, { name: "totalRevenue" }],
    dimensionFilter: {
      orGroup: {
        expressions: [
          { filter: { fieldName: "sessionMedium", stringFilter: { matchType: "EXACT", value: "email" } } },
          { filter: { fieldName: "sessionSource", stringFilter: { matchType: "CONTAINS", value: "newsletter" } } },
          { filter: { fieldName: "sessionSource", stringFilter: { matchType: "CONTAINS", value: "mailchimp" } } },
        ],
      },
    },
  };
}

function rq_newsletter_events(p: string, s: string, e: string, cs?: string, ce?: string) {
  return {
    property: `properties/${p}`,
    dateRanges: dr(s, e, cs, ce),
    dimensions: [{ name: "month" }, { name: "eventName" }],
    metrics: [{ name: "eventCount" }, { name: "eventCountPerUser" }],
    dimensionFilter: {
      orGroup: {
        expressions: ["newsletter_signup","newsletter_confirmation","newsletter_unsubscribe"]
          .map(v => ({ filter: { fieldName: "eventName", stringFilter: { matchType: "EXACT", value: v } } })),
      },
    },
  };
}

async function ga4(token: string, propertyId: string, body: any): Promise<any> {
  const pid = propertyId;
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${pid}:runReport`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw await upstreamError(resp, "ga4-kpi-dashboard-debug section");
  return await resp.json();
}

// ---------- Serve ----------
serve(async (req) => {
  const t0 = performance.now();
  const startedAt = iso();
  const debugId = crypto.randomUUID();

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  let step: Step = "parse_request";
  try {
    const body = await req.json().catch(() => ({}));
    const {
      siteId,
      startDate,
      endDate,
      comparisonStartDate,
      comparisonEndDate,
      sections, // optional: ["overall","channels",...]
      sectionTimeoutMs, // optional override
    } = body ?? {};

    // Platform admins only, checked before anything is read with the service role.
    step = "authorize";
    const authorization = req.headers.get("Authorization");
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL") || "",
      Deno.env.get("SUPABASE_ANON_KEY") || "",
      { global: { headers: { Authorization: authorization ?? "" } } },
    );
    const access = await requirePlatformAdmin(userClient, authorization);
    if (!access.ok) return fail(debugId, step, access.status, access.status === 401 ? "unauthorized" : "forbidden");

    step = "validate_input";
    if (!isUUID(siteId)) return fail(debugId, step, 400, "invalid_request");
    const range = validRange(startDate, endDate);
    if (!range || !inGA4Bounds(range)) return fail(debugId, step, 400, "invalid_date_range");
    const comparisonGiven = comparisonStartDate != null || comparisonEndDate != null;
    const comparison = comparisonGiven ? validRange(comparisonStartDate, comparisonEndDate) : null;
    if (comparisonGiven && !inGA4Bounds(comparison)) return fail(debugId, step, 400, "invalid_date_range");
    const { startDate: s, endDate: e } = range;
    const cs = comparison?.startDate;
    const ce = comparison?.endDate;

    step = "init_supabase";
    const url = Deno.env.get("SUPABASE_URL") || "";
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!url || !key) return fail(debugId, step, 500, "internal_error");
    const supabase = createClient(url, key);

    step = "load_site";
    const { data: site, error: siteError } = await supabase
      .from("sites")
      .select("ga_property_id, ga_integration_enabled")
      .eq("id", siteId)
      .maybeSingle();
    if (siteError || !site) return fail(debugId, step, 404, "site_not_found");

    step = "check_site_ga4";
    if (!site.ga_integration_enabled || !site.ga_property_id) return fail(debugId, step, 400, "ga4_not_configured");

    // Token (with timeout)
    step = "get_access_token";
    let token = "";
    try {
      token = await withTimeout(getGoogleAccessToken(Deno.env.get("GA4_SERVICE_ACCOUNT_KEY")), TOKEN_TIMEOUT_MS, "token");
    } catch (err) {
      if (err instanceof GA4Error) return fail(debugId, step, err.status, err.code, err.upstream);
      console.error(`[${debugId}] token failed`, (err as Error)?.name ?? "Error");
      return fail(debugId, step, 502, "ga4_auth_failed");
    }

    step = "fetch_sections";
    const sel: SectionKey[] = Array.isArray(sections) && sections.length
      ? sections.filter((k: string): k is SectionKey => DEFAULT_SECTIONS.includes(k as SectionKey))
      : DEFAULT_SECTIONS;

    const pid = site.ga_property_id as string;
    const timeout = typeof sectionTimeoutMs === "number"
      ? Math.min(Math.max(1000, sectionTimeoutMs), 20000)
      : SECTION_TIMEOUT_MS;

    const builders: Record<SectionKey, () => any> = {
      overall: () => rq_overall(pid, s, e, cs, ce),
      channels: () => rq_channels(pid, s, e, cs, ce),
      paid: () => rq_paid(pid, s, e, cs, ce),
      social: () => rq_social(pid, s, e, cs, ce),
      ai: () => rq_ai(pid, s, e, cs, ce),
      newsletter: () => rq_newsletter(pid, s, e, cs, ce),
      newsletter_events: () => rq_newsletter_events(pid, s, e, cs, ce),
    };

    // Each section runs on its own with its own timeout. Only row counts and error codes are
    // returned: the reports themselves are in the KPI view.
    const results: Record<string, { ok: true; rowCount: number }> = {};
    const errors: Record<string, { ok: false; code: GA4ErrorCode | "timeout"; upstream?: Upstream }> = {};

    await Promise.all(sel.map(async (k) => {
      try {
        const data = await withTimeout(ga4(token, pid, builders[k]()), timeout, `ga4:${k}`);
        results[k] = { ok: true, rowCount: Number(data?.rowCount ?? 0) || 0 };
      } catch (err) {
        if (err instanceof GA4Error) {
          errors[k] = { ok: false, code: err.code, ...(err.upstream ? { upstream: err.upstream } : {}) };
        } else {
          const timedOut = err instanceof Error && err.message.startsWith("Timeout after");
          if (!timedOut) console.error(`[${debugId}] ${k} failed`, (err as Error)?.name ?? "Error");
          errors[k] = { ok: false, code: timedOut ? "timeout" : "internal_error" };
        }
      }
    }));

    step = "format_response";
    const elapsed = (performance.now() - t0).toFixed(0) + "ms";
    return ok({
      ok: Object.keys(errors).length === 0,
      debugId,
      input: {
        siteId, startDate: s, endDate: e,
        comparisonStartDate: cs ?? null, comparisonEndDate: ce ?? null,
        sections: sel, sectionTimeoutMs: timeout,
      },
      results,
      errors,
      meta: { startedAt, finishedAt: iso(), elapsed },
    }, debugId);
  } catch (err) {
    const elapsed = (performance.now() - t0).toFixed(0) + "ms";
    console.error(`[${debugId}] unhandled at ${step} after ${elapsed}`, (err as Error)?.name ?? "Error");
    return fail(debugId, step, 500, "internal_error");
  }
});
