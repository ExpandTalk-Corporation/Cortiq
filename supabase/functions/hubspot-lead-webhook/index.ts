// HubSpot Lead Quality Webhook
// Receives contact.propertyChange events from HubSpot when lead_quality changes.
// GDPR: email is SHA-256 hashed immediately — never logged or stored in plain text.
// Only UPDATES existing conversion_events that match the hash AND have
// click_id_consent_given = true. Unmatched contacts are dropped (no insert).
// google-ads-quality-upload re-checks current consent before any export.
// GPC: this function shares nothing outside CortIQ; the Google Ads upload is what shares. A lead
// whose linked sessions ever sent GPC (_shared/gpc-stop.ts: own session, same gclid, same hashed
// email) is classified for the dashboard but never queued: upload_status = 'skipped_gpc'. An
// unverified lookup still queues 'pending', because the upload runs the same check and fails closed.
// Off: every write goes through the jurisdiction gate with purpose `conversion`, as record-conversion does. The
// customer's Off drops the event (200, so HubSpot does not retry). Ad-platform sharing Off is applied by the upload.
//
// Self-reported source (attribution layer 1.5): when the site configures a "how did you hear
// about us" contact property, its value is mapped IN MEMORY to a fixed category (trim +
// lower-case exact match, else `other`) and only the category is written, through
// apply_reported_channel_hubspot (marketing-consented rows under the site's policy version).
// The raw value is never stored, logged or sent to an LLM. Unmatched contacts are dropped: no
// queue, no retry. This path never reads quality_classified_at and never touches upload_status.
//
// Webhook secret: sealed in site_secrets (_shared/hubspot-secret.ts). The setup wizard stores it
// through the `_configure` call below (owner's JWT); it is never returned to any client.

import { createClient } from '../_shared/supabase.ts';
import { cleanChannelMap, mapReportedChannel } from '../_shared/reported-channel.ts';
import { gpcStop } from '../_shared/gpc-stop.ts';
import { jurisdictionGate, signalsFrom } from '../_shared/jurisdiction-edge.ts';
import { loadHubSpotSecret, MAX_HUBSPOT_SECRET_LENGTH, storeHubSpotSecret } from '../_shared/hubspot-secret.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-hubspot-signature, x-hubspot-signature-v3',
};

const QUALITY_VALUES: Record<string, number> = {
  Priority: 300,
  Qualified: 100,
  Challenge: 0,
};

async function sha256Hex(value: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(value.toLowerCase().trim());
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// Constant-time string compare — avoids leaking the secret via response timing.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256Base64(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}

async function verifyHubSpotSignature(req: Request, body: string, secret: string): Promise<boolean> {
  // Prefer v3 (HMAC-SHA256 over method+uri+body+timestamp, base64) when present.
  const v3 = req.headers.get('x-hubspot-signature-v3');
  const ts = req.headers.get('x-hubspot-request-timestamp');
  if (v3 && ts) {
    const tsNum = Number(ts);
    // Reject stale requests (>5 min) to blunt replay.
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 5 * 60 * 1000) return false;
    const expected = await hmacSha256Base64(secret, `${req.method}${req.url}${body}${ts}`);
    return timingSafeEqual(v3, expected);
  }
  // Fall back to v1: SHA-256(clientSecret + requestBody).
  const expected = await sha256Hex(secret + body);
  const received = req.headers.get('x-hubspot-signature') || '';
  return timingSafeEqual(received, expected);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // Health-check ping from wizard (no signature required)
  const url = new URL(req.url);
  const siteId = url.searchParams.get('site_id');

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  );

  try {
    const rawBody = await req.text();
    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Resolve site_id from URL param or body (body.site_id is used for wizard test pings via supabase.functions.invoke)
    const resolvedSiteId = siteId || (body._test ? body.site_id : null);

    // Test ping from the setup wizard. This path has no HubSpot signature, so it must
    // NOT reveal whether an arbitrary site_id exists to anonymous callers. Require the
    // caller's Supabase session and verify they own the site (the wizard invokes with
    // the user's JWT). Unauthenticated callers get a uniform 401 either way.
    if (body._test === true) {
      const authHeader = req.headers.get('Authorization') ?? '';
      const userClient = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_ANON_KEY') ?? '',
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: owned } = await userClient
        .from('sites')
        .select('id')
        .eq('id', resolvedSiteId ?? '')
        .eq('user_id', user.id)
        .maybeSingle();
      return new Response(JSON.stringify({ ok: !!owned }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Setup from the wizard: store the webhook secret sealed and turn the loop on. The secret
    // is write-only: the response never contains it.
    if (body._configure === true) {
      const authHeader = req.headers.get('Authorization') ?? '';
      const userClient = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_ANON_KEY') ?? '',
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const targetSite = typeof body.site_id === 'string' ? body.site_id : '';
      const { data: owned } = await userClient
        .from('sites')
        .select('id')
        .eq('id', targetSite)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!owned) {
        return new Response(JSON.stringify({ error: 'Site not found or access denied' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const newSecret = typeof body.secret === 'string' ? body.secret.trim() : '';
      const property = typeof body.quality_property === 'string' && body.quality_property.trim()
        ? body.quality_property.trim() : 'lead_quality';
      if (!newSecret || newSecret.length > MAX_HUBSPOT_SECRET_LENGTH || property.length > 100) {
        return new Response(JSON.stringify({ error: 'A webhook secret (max 512 characters) is required' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      try {
        await storeHubSpotSecret(supabase, targetSite, newSecret);
      } catch (_) {
        return new Response(JSON.stringify({ error: 'Could not store the webhook secret' }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { error: configError } = await supabase
        .from('sites')
        .update({ hubspot_quality_property: property, hubspot_lead_webhook_enabled: true })
        .eq('id', targetSite);
      if (configError) {
        return new Response(JSON.stringify({ error: 'Could not save the configuration' }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const effectiveSiteId = resolvedSiteId || siteId;
    if (!effectiveSiteId) {
      return new Response(JSON.stringify({ error: 'Missing site_id' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Fetch site config (property name); the secret is read sealed below.
    const { data: site, error: siteError } = await supabase
      .from('sites')
      .select('id, hubspot_quality_property')
      .eq('id', effectiveSiteId)
      .single();

    if (siteError || !site) {
      return new Response(JSON.stringify({ error: 'Invalid site' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Verify HubSpot signature. A missing secret means the site never completed
    // setup — reject rather than accepting unsigned writes (site_id is guessable).
    const secret = await loadHubSpotSecret(supabase, effectiveSiteId);
    if (!secret) {
      return new Response(JSON.stringify({ error: 'Webhook not configured' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const valid = await verifyHubSpotSignature(req, rawBody, secret);
    if (!valid) {
      console.warn('HubSpot signature mismatch for site', siteId);
      return new Response(JSON.stringify({ error: 'Invalid signature' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // HubSpot sends an array of subscription events
    const events: any[] = Array.isArray(body) ? body : [body];
    const qualityProperty = (site as any).hubspot_quality_property || 'lead_quality';

    // Self-reported source config. Its own query: before migration 20261210000001 the columns do
    // not exist, the query errors and the path stays off while lead quality keeps working.
    let reportedProperty: string | null = null;
    let reportedMap: ReturnType<typeof cleanChannelMap> = {};
    try {
      const { data: rc, error: rcError } = await supabase
        .from('sites')
        .select('reported_channel_hubspot_property, reported_channel_hubspot_map, reported_channel_policy_version')
        .eq('id', effectiveSiteId)
        .maybeSingle();
      if (!rcError && rc && (rc as any).reported_channel_policy_version && (rc as any).reported_channel_hubspot_property) {
        reportedProperty = (rc as any).reported_channel_hubspot_property;
        reportedMap = cleanChannelMap((rc as any).reported_channel_hubspot_map);
      }
    } catch (_) {
      reportedProperty = null;
    }
    let reportedCount = 0;

    // GDPR (art. 28.10 / DPA scope): HubSpot sends a plaintext email. It is hashed
    // immediately and the plaintext is never logged or persisted. The hash is used
    // ONLY to look up existing conversion_events from consenting website visitors.
    // Contacts with no matching consented conversion are dropped — nothing is
    // inserted or stored for them.
    let matchedCount = 0;
    let droppedCount = 0;

    // The visitor's country is not known here, so the site's strictest market decides when rules are enforced.
    // `sessionId` gives the consent ledger; the self-reported path has none (its RPC checks consent itself).
    const dropped = (sessionId?: unknown) =>
      jurisdictionGate(supabase, 'hubspot-lead-webhook', effectiveSiteId, Deno.env.get('JURISDICTION_ENFORCE'), sessionId)
        .gate((ledger) => ({
          visitor: { country: null, region: null, geoSource: 'unknown' },
          purpose: 'conversion',
          signals: signalsFrom(ledger, { trackerGate: [], gpcHeader: false }),
          technique: { storage: 'none', identifiers: 'none' },
        }));

    for (const event of events) {
      if (reportedProperty && event.propertyName === reportedProperty && event.propertyName !== qualityProperty) {
        // Map first; the raw value goes no further than this line.
        const category = mapReportedChannel(event.propertyValue ?? event.value, reportedMap);
        if (!category) continue;
        const contactEmail: unknown = event.email || event.properties?.email;
        if (typeof contactEmail !== 'string' || !contactEmail.trim()) continue;
        if (await dropped()) { droppedCount++; continue; }
        const { data: updated, error: applyError } = await supabase.rpc('apply_reported_channel_hubspot', {
          p_site_id: effectiveSiteId,
          p_hashed_email: await sha256Hex(contactEmail),
          p_category: category,
        });
        if (applyError) console.error('apply_reported_channel_hubspot failed:', applyError.code ?? 'unknown');
        else if (typeof updated === 'number') reportedCount += updated;
        continue;
      }
      if (event.propertyName !== qualityProperty) continue;

      const qualityValue: string = event.propertyValue || event.value || '';
      if (!qualityValue || !(qualityValue in QUALITY_VALUES)) continue;

      const rawEmail: unknown = event.email || event.properties?.email;
      if (typeof rawEmail !== 'string' || !rawEmail.trim()) continue;
      const hashedEmail = await sha256Hex(rawEmail);
      const numericValue = QUALITY_VALUES[qualityValue];

      // Match only consented conversions for this site that are not yet classified.
      const { data: convEvents, error: matchError } = await supabase
        .from('conversion_events')
        .select('id, gclid, upload_status, form_data')
        .eq('site_id', effectiveSiteId)
        .eq('hashed_email', hashedEmail)
        .eq('click_id_consent_given', true)
        .is('quality_classified_at', null) // Don't re-classify already classified leads
        .limit(5);

      if (matchError) throw matchError; // 500: HubSpot sends the lead again

      // No consented match: drop the contact. Never insert a row for it.
      if (!convEvents || convEvents.length === 0) continue;

      for (const ce of convEvents) {
        const sessionId = (ce.form_data as { tracking_session_id?: unknown } | null)?.tracking_session_id;
        if (await dropped(sessionId)) { droppedCount++; continue; }
        const hasGclid = !!ce.gclid;
        let uploadStatus = hasGclid ? 'pending' : 'skipped_no_gclid';
        if (hasGclid) {
          const gpc = await gpcStop(supabase, effectiveSiteId, {
            sessionId, gclid: ce.gclid, hashedEmail,
          });
          if (gpc.reason === 'gpc') uploadStatus = 'skipped_gpc';
        }

        // Atomic claim: only update if still unclassified, so two concurrent webhook
        // deliveries can't both classify (and later double-upload) the same lead.
        const { data: claimed, error: updateError } = await supabase
          .from('conversion_events')
          .update({
            lead_quality: qualityValue,
            quality_value: numericValue,
            quality_classified_at: new Date().toISOString(),
            upload_status: uploadStatus,
          })
          .eq('id', ce.id)
          .eq('site_id', effectiveSiteId)
          .eq('click_id_consent_given', true)
          .is('quality_classified_at', null)
          .select('id');
        if (updateError) throw updateError;
        matchedCount += claimed?.length ?? 0;
      }
    }

    // 200 for a handled delivery, matched or not, so HubSpot does not retry unmatched contacts. A database error is a 500.
    return new Response(JSON.stringify({ ok: true, processed: events.length, matched: matchedCount > 0, matched_count: matchedCount, reported_count: reportedCount, ...(droppedCount ? { skipped: 'jurisdiction', skipped_count: droppedCount } : {}) }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (err) {
    // Log only the error type: messages from the DB client can echo filter values.
    console.error('hubspot-lead-webhook error:', err instanceof Error ? err.name : 'unknown');
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
