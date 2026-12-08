import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from '../_shared/supabase.ts';
import { requireSiteManager } from '../_shared/site-access.ts';
import {
  GA4Error, ga4ErrorBody, ga4Range, parseServiceAccount, toClientError, upstreamError,
} from '../_shared/ga4-guard.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/** Longest range one import may ask GA4 for. */
const MAX_IMPORT_DAYS = 92;
/** Most GA4 rows one import reads (and so the most conversion rows it can write). */
export const MAX_IMPORT_ROWS = 1000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    let body: any;
    try { body = await req.json(); } catch { return json({ ...ga4ErrorBody('invalid_request'), success: false }, 400); }
    const { siteId, startDate, endDate } = body ?? {};

    // The import writes rows under the site and spends GA4 quota, so only the site's owner
    // or an owner/admin of its organization may run it (members and viewers get 403).
    const authorization = req.headers.get('Authorization');
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authorization ?? '' } } },
    );
    const access = await requireSiteManager(userClient, authorization, siteId);
    if (!access.ok) {
      return json({ error: access.error, success: false }, access.status);
    }

    const range = ga4Range(startDate, endDate, { maxDays: MAX_IMPORT_DAYS });
    if (!range) return json({ ...ga4ErrorBody('invalid_date_range'), success: false }, 400);

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    const { data: siteData, error: siteError } = await supabase
      .from('sites')
      .select('ga_property_id, domain')
      .eq('id', siteId)
      .maybeSingle();

    if (siteError) {
      console.error('[ga4-import] site lookup failed', siteError.code ?? '');
      throw new GA4Error('internal_error', 500);
    }
    if (!siteData) throw new GA4Error('site_not_found', 404);
    if (!siteData.ga_property_id) throw new GA4Error('ga4_not_configured', 400);

    const ga4Data = await fetchGA4Analytics({
      propertyId: siteData.ga_property_id,
      startDate: range.startDate,
      endDate: range.endDate,
      domain: siteData.domain,
    });

    const processedData = await processGA4Data(supabase, siteId, range, ga4Data);
    console.log('[ga4-import] done', processedData);

    return json({ success: true, data: processedData, message: 'GA4 data imported' });
  } catch (error) {
    const { code, status } = toClientError(error, 'ga4-import');
    return json({ ...ga4ErrorBody(code), success: false }, status);
  }
});

async function fetchGA4Analytics({
  propertyId,
  startDate,
  endDate,
  domain
}: {
  propertyId: string;
  startDate: string;
  endDate: string;
  domain: string;
}) {
  const accessToken = await getGA4AccessToken();

  const apiUrl = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;

  const requestBody = {
    dateRanges: [{ startDate, endDate }],
    dimensions: [
      { name: 'pagePath' },
      { name: 'eventName' },
      { name: 'sessionSourceMedium' },
      { name: 'deviceCategory' }
    ],
    metrics: [
      { name: 'sessions' },
      { name: 'screenPageViews' },
      { name: 'eventCount' },
      { name: 'conversions' },
      { name: 'engagementRate' }
    ],
    dimensionFilter: {
      filter: {
        fieldName: 'hostName',
        stringFilter: { matchType: 'CONTAINS', value: domain }
      }
    },
    orderBys: [{ metric: { metricName: 'conversions' }, desc: true }],
    limit: MAX_IMPORT_ROWS,
  };

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requestBody)
  });

  if (!response.ok) throw await upstreamError(response, 'ga4-import runReport');
  return await response.json();
}

function base64url(input: string | ArrayBuffer): string {
  const str = typeof input === 'string' ? input : String.fromCharCode(...new Uint8Array(input));
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

async function getGA4AccessToken(): Promise<string> {
  const serviceAccount = parseServiceAccount(Deno.env.get('GA4_SERVICE_ACCOUNT_KEY'));

  try {
    const now = Math.floor(Date.now() / 1000);
    const textToSign = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/analytics.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now
    }))}`;

    let privateKeyPem = serviceAccount.private_key;
    if (!privateKeyPem.includes('-----BEGIN')) {
      privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${privateKeyPem}\n-----END PRIVATE KEY-----`;
    }
    const pemContents = privateKeyPem
      .replace(/-----BEGIN PRIVATE KEY-----/, '')
      .replace(/-----END PRIVATE KEY-----/, '')
      .replace(/\\n/g, '')
      .replace(/\s/g, '');
    const keyData = Uint8Array.from(atob(pemContents), c => c.charCodeAt(0));

    const privateKey = await crypto.subtle.importKey(
      'pkcs8', keyData, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
    );
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(textToSign));
    const jwt = `${textToSign}.${base64url(signature)}`;

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
    });

    if (!tokenResponse.ok) {
      await upstreamError(tokenResponse, 'ga4-import token');
      throw new GA4Error('ga4_auth_failed', 502);
    }
    const tokenData = await tokenResponse.json();
    if (!tokenData?.access_token) throw new GA4Error('ga4_auth_failed', 502);
    return tokenData.access_token;
  } catch (error) {
    if (error instanceof GA4Error) throw error;
    console.error('[ga4-import] could not sign the service account token', (error as Error)?.name ?? 'Error');
    throw new GA4Error('ga4_auth_failed', 502);
  }
}

/** A stable UUID for one GA4 report row, so a repeated import of the same range finds the same id. */
async function rowKey(parts: string[]): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\u001f'))));
  const b = digest.slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50; // version 5-style marker (name-based)
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Stores GA4 conversions in conversion_events (event_type 'ga4_import'). Each GA4 row gets a
 * deterministic session_id derived from site, range and the row's dimensions, so importing
 * the same range again inserts nothing new (rows already present are skipped, and
 * uq_conversion_events_dedup rejects any that slip through). Page views are not written:
 * page_views rows need a real tracking session.
 */
async function processGA4Data(
  supabase: any,
  siteId: string,
  range: { startDate: string; endDate: string },
  ga4Data: any,
) {
  const rows: any[] = (ga4Data?.rows ?? []).slice(0, MAX_IMPORT_ROWS);
  let sessions = 0;
  let events = 0;
  const candidates = new Map<string, Record<string, unknown>>();

  for (const row of rows) {
    const dims: string[] = (row.dimensionValues ?? []).map((v: any) => String(v?.value ?? ''));
    const metrics: string[] = (row.metricValues ?? []).map((v: any) => String(v?.value ?? '0'));
    const [pagePath = '', eventName = '', sourceMedium = '', device = ''] = dims;

    sessions += parseInt(metrics[0]) || 0;
    events += parseInt(metrics[2]) || 0;
    const conversions = parseFloat(metrics[3]) || 0;

    if (conversions > 0 && eventName && eventName !== '(not set)') {
      const sessionId = await rowKey(['ga4_import', siteId, range.startDate, range.endDate, pagePath, eventName, sourceMedium, device]);
      candidates.set(sessionId, {
        site_id: siteId,
        event_type: 'ga4_import',
        event_name: eventName.slice(0, 200),
        event_value: conversions,
        session_id: sessionId,
      });
    }
  }

  const ids = [...candidates.keys()];
  const existing = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('conversion_events')
      .select('session_id')
      .eq('site_id', siteId)
      .eq('event_type', 'ga4_import')
      .in('session_id', ids.slice(i, i + 200));
    if (error) {
      console.error('[ga4-import] existing-row lookup failed', error.code ?? '');
      throw new GA4Error('internal_error', 500);
    }
    for (const r of data ?? []) existing.add(r.session_id);
  }

  const toInsert = ids.filter(id => !existing.has(id)).map(id => candidates.get(id)!);
  let inserted = 0;
  let failed = 0;
  for (let i = 0; i < toInsert.length; i += 200) {
    const chunk = toInsert.slice(i, i + 200);
    const { error } = await supabase.from('conversion_events').insert(chunk);
    if (error) {
      failed += chunk.length;
      console.error('[ga4-import] conversion insert failed', error.code ?? '');
    } else {
      inserted += chunk.length;
    }
  }

  return {
    rows: rows.length,
    truncated: rows.length >= MAX_IMPORT_ROWS,
    sessions,
    events,
    conversions: inserted,
    conversionsAlreadyImported: existing.size,
    conversionsFailed: failed,
  };
}
