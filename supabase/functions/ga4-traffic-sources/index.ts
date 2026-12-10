import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from '../_shared/supabase.ts';
import {
  GA4Error, ga4ErrorBody, ga4Range, parseServiceAccount, toClientError, upstreamError,
} from '../_shared/ga4-guard.ts';
import { requireSiteAccess } from '../_shared/site-access.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  console.log('🚀 GA4 Traffic Sources function started');
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    let body: { siteId?: string; startDate?: unknown; endDate?: unknown };
    try { body = await req.json(); } catch { throw new GA4Error('invalid_request', 400); }
    const { siteId } = body ?? {};
    if (!siteId) throw new GA4Error('invalid_request', 400);
    // Older clients sent full ISO timestamps; keep accepting them by their date part.
    const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : v);
    const range = ga4Range(day(body.startDate), day(body.endDate));
    if (!range) throw new GA4Error('invalid_date_range', 400);
    const { startDate, endDate } = range;

    // Caller must be signed in and have access to the site (owner or organization member, RLS on sites).
    const authorization = req.headers.get('Authorization');
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authorization ?? '' } } },
    );
    const access = await requireSiteAccess(userClient, authorization, siteId);
    if (!access.ok) {
      if (access.status === 401) return new Response('Unauthorized', { status: 401, headers: corsHeaders });
      throw new GA4Error(access.status === 400 ? 'invalid_request' : 'forbidden', access.status);
    }

    // Get site with GA Property ID
    const { data: site, error: siteError } = await supabaseClient
      .from('sites')
      .select('ga_property_id, site_name')
      .eq('id', siteId)
      .single();

    if (siteError || !site) {
      console.error('[ga4-traffic-sources] site lookup failed', siteError?.code ?? '');
      throw new GA4Error('site_not_found', 404);
    }

    if (!site.ga_property_id) {
      return new Response(JSON.stringify(ga4ErrorBody('ga4_not_configured', { needsConfiguration: true })), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Access token (the service account key is never echoed in an error)
    const accessToken = await getGoogleAccessToken(Deno.env.get('GA4_SERVICE_ACCOUNT_KEY'));
    const formattedStartDate = startDate;
    const formattedEndDate = endDate;

    // GA4 API request med sessionDefaultChannelGroup för bättre kategorisering
    const reportRequest = {
      dateRanges: [{ startDate: formattedStartDate, endDate: formattedEndDate }],
      dimensions: [
        { name: "sessionSource" },
        { name: "sessionMedium" },
        { name: "sessionDefaultChannelGroup" },
        { name: "firstUserSource" },
        { name: "firstUserMedium" }
      ],
      metrics: [
        { name: "sessions" },
        { name: "activeUsers" },
        { name: "newUsers" },
        { name: "screenPageViews" }
      ],
      orderBys: [
        {
          metric: { metricName: "sessions" },
          desc: true
        }
      ],
      limit: 1000
    };

    console.log('Making GA4 API request for property:', site.ga_property_id);

    const ga4Response = await fetch(
      `https://analyticsdata.googleapis.com/v1beta/properties/${site.ga_property_id}:runReport`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(reportRequest),
      }
    );

    if (!ga4Response.ok) throw await upstreamError(ga4Response, 'ga4-traffic-sources runReport');

    const ga4Data = await ga4Response.json();
    console.log('GA4 API response received');
    console.log('Total rows:', ga4Data.rows?.length || 0);
    console.log('Row count:', ga4Data.rowCount || 'not specified');
    
    // Logga alla rader för debugging
    if (ga4Data.rows && ga4Data.rows.length > 0) {
      console.log('All GA4 rows:', JSON.stringify(ga4Data.rows, null, 2));
    }

    // Bearbetning av svaret med nya dimensioner
    const trafficSources = Array.isArray(ga4Data.rows) ? ga4Data.rows.map((row: any) => {
      const sessionSource = row.dimensionValues?.[0]?.value ?? '(not set)';
      const sessionMedium = row.dimensionValues?.[1]?.value ?? '(not set)';
      const defaultChannelGroup = row.dimensionValues?.[2]?.value ?? '(not set)';
      const firstUserSource = row.dimensionValues?.[3]?.value ?? sessionSource;
      const firstUserMedium = row.dimensionValues?.[4]?.value ?? sessionMedium;
      
      return {
        source: sessionSource,
        medium: sessionMedium,
        sourceMedium: `${sessionSource} / ${sessionMedium}`,
        defaultChannelGroup: defaultChannelGroup,
        firstUserSource: firstUserSource,
        firstUserMedium: firstUserMedium,
        sessions: parseInt(row.metricValues?.[0]?.value ?? '0'),
        users: parseInt(row.metricValues?.[1]?.value ?? '0'),
        newUsers: parseInt(row.metricValues?.[2]?.value ?? '0'),
        pageViews: parseInt(row.metricValues?.[3]?.value ?? '0')
      };
    }) : [];

    // Logga traffic sources för debugging
    console.log('Processed traffic sources:');
    console.table(trafficSources);

    // Använd GA4's defaultChannelGroup för bättre kategorisering
    const categorizedSources = trafficSources.map((source: any) => {
      let category = 'Övrigt';
      
      // Använd först GA4's egen kategorisering
      if (source.defaultChannelGroup && source.defaultChannelGroup !== '(not set)') {
        switch (source.defaultChannelGroup.toLowerCase()) {
          case 'direct':
            category = 'Direkt trafik';
            break;
          case 'organic search':
            category = 'Organisk sökning';
            break;
          case 'organic social':
            category = 'Organiska sociala medier';
            break;
          case 'paid search':
            category = 'Betald sökning';
            break;
          case 'paid social':
            category = 'Betalda sociala medier';
            break;
          case 'referral':
            category = 'Hänvisningar';
            break;
          case 'email':
            category = 'E-post';
            break;
          case 'display':
            category = 'Display-annonsering';
            break;
          case 'affiliates':
            category = 'Affiliate';
            break;
          case 'video':
            category = 'Video';
            break;
          default:
            category = source.defaultChannelGroup;
        }
      } else {
        // Fallback till manuell kategorisering
        const medium = source.medium.toLowerCase();
        const sourceLower = source.source.toLowerCase();
        
        if (medium === 'organic') {
          category = 'Organisk sökning';
        } else if (medium === 'cpc' || medium === 'ppc' || medium.includes('paid')) {
          category = 'Betald sökning';
        } else if (medium === 'referral') {
          category = 'Hänvisningar';
        } else if (medium === 'social' || ['facebook', 'instagram', 'twitter', 'linkedin', 'youtube'].some(social => sourceLower.includes(social))) {
          category = 'Sociala medier';
        } else if (medium === 'email' || sourceLower.includes('mail')) {
          category = 'E-post';
        } else if (medium === 'direct' || medium === '(none)' || sourceLower === '(direct)') {
          category = 'Direkt trafik';
        } else if (medium.includes('display') || medium.includes('banner')) {
          category = 'Display-annonsering';
        } else if (medium.includes('affiliate')) {
          category = 'Affiliate';
        }
      }
      
      return { ...source, category };
    });

    // Logga kategorisering för debugging
    console.log('Categorized sources summary:');
    const categoryCount = categorizedSources.reduce((acc: any, source: any) => {
      acc[source.category] = (acc[source.category] || 0) + source.sessions;
      return acc;
    }, {});
    console.log(categoryCount);

    // Beräkna kategoristatistik
    const categoryStats = categorizedSources.reduce((acc: any, source: any) => {
      if (!acc[source.category]) {
        acc[source.category] = {
          category: source.category,
          sessions: 0,
          users: 0,
          pageViews: 0
        };
      }
      acc[source.category].sessions += source.sessions;
      acc[source.category].users += source.users;
      acc[source.category].pageViews += source.pageViews;
      return acc;
    }, {});

    const categories = Object.values(categoryStats).sort((a: any, b: any) => b.sessions - a.sessions);

    return new Response(JSON.stringify({
      success: true,
      trafficSources: categorizedSources,
      categories,
      totalSessions: trafficSources.reduce((sum: number, source: any) => sum + source.sessions, 0),
      dateRange: { startDate, endDate },
      debug: {
        totalRows: ga4Data.rows?.length || 0,
        propertyId: site.ga_property_id,
        dateRange: `${startDate} to ${endDate}`,
        processedSources: trafficSources.length,
        categorizedSourcesCount: categorizedSources.length
      }
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error) {
    const { code, status } = toClientError(error, 'ga4-traffic-sources');
    return new Response(JSON.stringify(ga4ErrorBody(code)), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});

async function getGoogleAccessToken(serviceAccountKey: string | undefined): Promise<string> {
  const key = parseServiceAccount(serviceAccountKey);
  
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/analytics.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  };

  const header = { alg: 'RS256', typ: 'JWT' };
  const jwt = await createJWT(header, payload, key.private_key);

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!response.ok) {
    await upstreamError(response, 'ga4-traffic-sources token');
    throw new GA4Error('ga4_auth_failed', 502);
  }
  const data = await response.json();
  if (!data?.access_token) throw new GA4Error('ga4_auth_failed', 502);
  return data.access_token;
}

async function createJWT(header: any, payload: any, privateKey: string): Promise<string> {
  const encoder = new TextEncoder();
  
  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  
  const data = `${headerB64}.${payloadB64}`;
  const signature = await signWithRSA(data, privateKey);
  
  return `${data}.${signature}`;
}

async function signWithRSA(data: string, privateKey: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    str2ab(atob(privateKey.replace(/-----BEGIN PRIVATE KEY-----/g, '').replace(/-----END PRIVATE KEY-----/g, '').replace(/\s/g, ''))),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(data)
  );

  return btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function str2ab(str: string): ArrayBuffer {
  const buf = new ArrayBuffer(str.length);
  const bufView = new Uint8Array(buf);
  for (let i = 0, strLen = str.length; i < strLen; i++) {
    bufView[i] = str.charCodeAt(i);
  }
  return buf;
}