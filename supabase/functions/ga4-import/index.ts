import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from '../_shared/supabase.ts';
import { requireSiteManager } from '../_shared/site-access.ts';
import {
  GA4Error, ga4ErrorBody, ga4Range, parseServiceAccount, toClientError, upstreamError,
} from '../_shared/ga4-guard.ts';
import { dailyRows, fetchAllPages, PAGE_SIZE, replaceThrough } from './daily.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/** Longest range one import may ask GA4 for. */
const MAX_IMPORT_DAYS = 92;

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

    const accessToken = await getGA4AccessToken();

    const { data: run, error: runError } = await supabase
      .from('external_import_runs')
      .insert({ site_id: siteId, source: 'ga4', date_from: range.startDate, date_to: range.endDate })
      .select('id')
      .single();
    if (runError?.code === '23505') throw new GA4Error('import_running', 409);   // external_import_runs_one_running
    if (runError || !run) {
      console.error('[ga4-import] run insert failed', runError?.code ?? '');
      throw new GA4Error('internal_error', 500);
    }

    try {
      const report = await fetchGA4Report({
        accessToken,
        propertyId: siteData.ga_property_id,
        startDate: range.startDate,
        endDate: range.endDate,
        domain: siteData.domain,
      });
      const rows = dailyRows(report.rows, range);
      const status = report.truncated ? 'truncated' : 'ok';
      const { data: stored, error } = await supabase.rpc('replace_external_conversions', {
        p_run_id: run.id, p_rows: rows, p_status: status,
        // A truncated run replaces only the days GA4 returned in full.
        p_through: replaceThrough(report.rows, report.truncated, range.startDate),
      });
      if (error) {
        console.error('[ga4-import] replace failed', error.code ?? '');
        throw new GA4Error('internal_error', 500);
      }
      const data = {
        runId: run.id,
        status,
        rows: report.rows.length,
        stored: Number(stored ?? 0),
        days: new Set(rows.map((r) => r.day)).size,
        conversions: rows.reduce((n, r) => n + r.conversions, 0),
      };
      console.log('[ga4-import] done', { status, rows: data.rows, stored: data.stored });
      return json({ success: true, data, message: 'GA4 data imported' });
    } catch (error) {
      await supabase.from('external_import_runs')
        .update({ status: 'failed', finished_at: new Date().toISOString(), error: error instanceof GA4Error ? error.code : 'internal_error' })
        .eq('id', run.id)
        .eq('status', 'running');
      throw error;
    }
  } catch (error) {
    const { code, status } = toClientError(error, 'ga4-import');
    return json({ ...ga4ErrorBody(code), success: false }, status);
  }
});

async function fetchGA4Report({
  accessToken,
  propertyId,
  startDate,
  endDate,
  domain,
}: {
  accessToken: string;
  propertyId: string;
  startDate: string;
  endDate: string;
  domain: string;
}) {
  const apiUrl = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;

  return await fetchAllPages(async (offset) => {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRanges: [{ startDate, endDate }],
        // Order matters: dailyRows() reads dimensions and metrics by position.
        dimensions: [
          { name: 'date' },
          { name: 'pagePath' },
          { name: 'eventName' },
          { name: 'sessionSourceMedium' },
          { name: 'deviceCategory' },
        ],
        metrics: [{ name: 'eventCount' }, { name: 'conversions' }],
        dimensionFilter: {
          filter: { fieldName: 'hostName', stringFilter: { matchType: 'CONTAINS', value: domain } },
        },
        metricFilter: {
          filter: { fieldName: 'conversions', numericFilter: { operation: 'GREATER_THAN', value: { doubleValue: 0 } } },
        },
        // A total order, so offset paging neither repeats nor skips rows.
        orderBys: [
          { dimension: { dimensionName: 'date' } },
          { dimension: { dimensionName: 'pagePath' } },
          { dimension: { dimensionName: 'eventName' } },
          { dimension: { dimensionName: 'sessionSourceMedium' } },
          { dimension: { dimensionName: 'deviceCategory' } },
        ],
        limit: PAGE_SIZE,
        offset,
      }),
    });
    if (!response.ok) throw await upstreamError(response, 'ga4-import runReport');
    return await response.json();
  });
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
