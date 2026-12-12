import { createClient } from '../_shared/supabase.ts';
import { findCompanyByAccountKey } from '../_shared/account-key.ts';
import { sanitize } from './sanitize.ts';
import { resolveSite } from "../_shared/resolve-site.ts";
import { skipTrackingCheck } from '../_shared/tracking-check-ua.ts';
import { resolveGeo, geoKey } from '../_shared/geo.ts';
import { jurisdictionGate, signalsFrom, visitorFrom } from '../_shared/jurisdiction-edge.ts';
import { dayInZone, siteTimeZone } from '../_shared/site-time.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  const tc = skipTrackingCheck(req, corsHeaders);
  if (tc) return tc;

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return new Response(JSON.stringify({ error: 'missing bearer' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const apiKey = authHeader.replace('Bearer ', '');

    const body = await req.json();
    const siteId = String(body.siteId ?? '');
    if (!siteId) {
      return new Response(JSON.stringify({ error: 'missing siteId' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Authorize the site against the key. Accept either the site's own tracking_id
    // or the owning company's account key (same model as track-event).
    // siteId may be an account id (WordPress plugin); resolveSite maps it via the Origin.
    const site = await resolveSite(supabase, siteId, req.headers.get('origin'), 'id, is_active, tracking_id, user_id');
    let authorized = false;
    if (site && site.is_active) {
      authorized = site.tracking_id === apiKey;
      if (!authorized) {
        const company = await findCompanyByAccountKey<{ id: string }>(supabase, apiKey, 'id');
        authorized = !!company && site.user_id === company.id;
      }
    }
    if (!authorized) {
      return new Response(JSON.stringify({ error: 'forbidden' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    let clean;
    try {
      clean = sanitize(body);
    } catch (e) {
      return new Response(JSON.stringify({ error: 'invalid payload', detail: String(e) }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Jurisdiction (statistics): the customer's own Off drops now; opt_in and market rules stay shadow.
    // The payload carries no session id, so there is no ledger read; the tracker sends it only after consent.
    const drop = await jurisdictionGate(supabase, 'link-click-counter', site!.id, Deno.env.get('JURISDICTION_ENFORCE')).gate(async () => ({
      visitor: visitorFrom(await resolveGeo(req, { key: geoKey(), timeZone: null })), purpose: 'statistics',
      signals: signalsFrom(null, { trackerGate: ['analytics'], gpcHeader: req.headers.get('sec-gpc') === '1' }),
      technique: { storage: 'none', identifiers: 'none' },
    }));
    if (drop) {
      return new Response(JSON.stringify({ ok: true, skipped: 'jurisdiction' }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // The site's local day (sites.timezone, UTC when unset), like every other report day.
    const day = dayInZone(new Date(), await siteTimeZone(supabase, site!.id));
    // Atomic upsert-increment. Requires the unique index from Task 1.
    const { error } = await supabase.rpc('increment_link_click', {
      p_site_id: site!.id,
      p_page_path: clean.pagePath,
      p_link_kind: clean.linkKind,
      p_link_key: clean.linkKey,
      p_link_label: clean.linkLabel,
      p_device_type: clean.deviceType,
      p_day: day,
    });
    if (error) {
      console.error('increment_link_click failed:', error);
      return new Response(JSON.stringify({ error: 'write failed' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({ ok: true }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (e) {
    console.error('link-click-counter error:', e);
    // Never break the host page — always return, never throw to the client.
    return new Response(JSON.stringify({ ok: false }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
