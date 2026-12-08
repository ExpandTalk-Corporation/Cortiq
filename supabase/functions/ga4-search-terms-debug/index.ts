import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "../_shared/supabase.ts";
import { requirePlatformAdmin } from "../_shared/site-access.ts";
import {
  GA4Error, GA4_ERROR_MESSAGES, type GA4ErrorCode, ga4Range, parseServiceAccount, upstreamError,
} from "../_shared/ga4-guard.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type Step =
  | "parse_request"
  | "validate_input"
  | "authorize"
  | "init_supabase"
  | "load_site"
  | "check_site_ga4"
  | "get_service_key"
  | "get_access_token"
  | "ga4_fetch"
  | "format_response";

function ok<T>(body: T, debugId: string, extra: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ ok: true, debugId, ...extra, ...body }, null, 2), {
    headers: { ...corsHeaders, "Content-Type": "application/json", "X-Debug-Id": debugId },
    status: 200,
  });
}

/**
 * Platform admins only. The body carries the failing step, a fixed error code, the HTTP status
 * and Google's status word — never Google's response body, request bodies or site settings.
 */
function fail(
  debugId: string,
  step: Step,
  status: number,
  code: GA4ErrorCode | "unauthorized",
  upstream?: { httpStatus: number; googleStatus: string | null },
) {
  const message = code === "unauthorized" ? "Unauthorized" : GA4_ERROR_MESSAGES[code];
  return new Response(
    JSON.stringify({ ok: false, debugId, error: { step, status, code, message, ...(upstream ? { upstream } : {}) } }, null, 2),
    {
      headers: { ...corsHeaders, "Content-Type": "application/json", "X-Debug-Id": debugId },
      status,
    },
  );
}

function isUUID(v?: string): boolean {
  return !!v && /^[0-9a-fA-F-]{36}$/.test(v);
}

function iso(d = new Date()) {
  return d.toISOString();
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
  const data = `${headerB64}.${payloadB64}`;

  const pk = (key.private_key as string)
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const imported = await crypto.subtle.importKey(
    "pkcs8",
    str2ab(atob(pk)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", imported, new TextEncoder().encode(data));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const jwt = `${data}.${sigB64}`;

  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!resp.ok) {
    const err = await upstreamError(resp, "ga4-search-terms-debug token");
    const authErr = new GA4Error("ga4_auth_failed", 502);
    authErr.upstream = err.upstream;
    throw authErr;
  }
  const json = await resp.json();
  if (!json?.access_token) throw new GA4Error("ga4_auth_failed", 502);
  return json.access_token as string;
}

function str2ab(str: string) {
  const buf = new ArrayBuffer(str.length);
  const bufView = new Uint8Array(buf);
  for (let i = 0; i < str.length; i++) bufView[i] = str.charCodeAt(i);
  return buf;
}

serve(async (req) => {
  const t0 = performance.now();
  const debugId = crypto.randomUUID();
  const startedAt = iso();

  // CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders, status: 204 });
  }

  let step: Step = "parse_request";
  try {
    const body = await req.json().catch(() => ({}));
    const { siteId, startDate, endDate } = body ?? {};

    // 1) Platform admins only, checked before anything is read with the service role.
    step = "authorize";
    const authorization = req.headers.get("Authorization");
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL") || "",
      Deno.env.get("SUPABASE_ANON_KEY") || "",
      { global: { headers: { Authorization: authorization ?? "" } } },
    );
    const access = await requirePlatformAdmin(userClient, authorization);
    if (!access.ok) return fail(debugId, step, access.status, access.status === 401 ? "unauthorized" : "forbidden");

    // 2) Input
    step = "validate_input";
    if (!isUUID(siteId)) return fail(debugId, step, 400, "invalid_request");
    const range = ga4Range(startDate, endDate, { defaultDays: 30 });
    if (!range) return fail(debugId, step, 400, "invalid_date_range");

    step = "init_supabase";
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !supabaseKey) return fail(debugId, step, 500, "internal_error");
    const supabase = createClient(supabaseUrl, supabaseKey);

    step = "load_site";
    const { data: site, error: siteError } = await supabase
      .from("sites")
      .select("ga_property_id, ga_integration_enabled")
      .eq("id", siteId)
      .maybeSingle();
    if (siteError || !site) return fail(debugId, step, 404, "site_not_found");

    step = "check_site_ga4";
    if (!site.ga_integration_enabled || !site.ga_property_id) return fail(debugId, step, 400, "ga4_not_configured");

    step = "get_access_token";
    let accessToken = "";
    try {
      accessToken = await getGoogleAccessToken(Deno.env.get("GA4_SERVICE_ACCOUNT_KEY"));
    } catch (e) {
      if (e instanceof GA4Error) return fail(debugId, step, e.status, e.code, e.upstream);
      console.error(`[${debugId}] token signing failed`, (e as Error)?.name ?? "Error");
      return fail(debugId, step, 502, "ga4_auth_failed");
    }

    step = "ga4_fetch";
    const requestBody = {
      property: `properties/${site.ga_property_id}`,
      dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
      dimensions: [{ name: "searchTerm" }, { name: "date" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: {
        filter: {
          fieldName: "eventName",
          stringFilter: { matchType: "EXACT", value: "view_search_results" },
        },
      },
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 50,
    };

    const gaResp = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${site.ga_property_id}:runReport`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(requestBody),
    });
    if (!gaResp.ok) {
      const err = await upstreamError(gaResp, `ga4-search-terms-debug ${debugId}`);
      return fail(debugId, step, err.status, err.code, err.upstream);
    }

    step = "format_response";
    const parsed = await gaResp.json().catch(() => ({}));
    const rows: any[] = parsed?.rows ?? [];
    const elapsed = (performance.now() - t0).toFixed(0) + "ms";
    console.log(`[${debugId}] done ${elapsed}, rows=${rows.length}`);

    // Counts only: the terms themselves are in the Search terms view.
    return ok(
      { rowCount: Number(parsed?.rowCount ?? rows.length) || 0, meta: { startedAt, finishedAt: iso(), elapsed, input: { siteId, ...range } } },
      debugId,
    );
  } catch (e) {
    const elapsed = (performance.now() - t0).toFixed(0) + "ms";
    console.error(`[${debugId}] unhandled error at ${step} after ${elapsed}`, (e as Error)?.name ?? "Error");
    return fail(debugId, step, 500, "internal_error");
  }
});
