import { createClient } from '../_shared/supabase.ts';
import { findCompanyByAccountKey } from '../_shared/account-key.ts';
import { anonymizeIP } from '../_shared/ip.ts';
import { resolveGeo, geoKey } from '../_shared/geo.ts';
import { storedReferrer } from '../_shared/referrer.js';
import { normalizeGoals, clientGoals, matchPageVisitGoals } from '../_shared/conversion-goals.js';
import { normalizeSessionTimeout } from '../_shared/session-timeout.js';
import { browserAndOs } from '../_shared/user-agent.js';
import { skipTrackingCheck } from '../_shared/tracking-check-ua.ts';
import { sanitizeInteraction } from '../_shared/interaction.js';
import { jurisdictionGate, runShadow, signalsFrom, visitorFrom } from '../_shared/jurisdiction-edge.ts';
import { cleanChannelMap, isReportedChannel } from '../_shared/reported-channel.ts';
import { sessionEventFrom, recordSessionEvent } from '../_shared/session-events.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface TrackingEventRequest {
  company_id: string;
  content_type: 'image' | 'form' | 'event' | 'survey' | 'chatbot' | 'page';
  content_id: string;
  event_type: 'view' | 'click' | 'conversion' | 'submission' | 'heatmap' | 'form_session' | 'content' | 'interaction';
  platform?: string;
  session_id: string;
  metadata?: {
    user_agent?: string;
    referrer?: string;
    country?: string;
    device_type?: string;
    [key: string]: any;
  };
  timestamp?: number;
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
  const tc = skipTrackingCheck(req, corsHeaders);
  if (tc) return tc;

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Extract API key from Authorization header
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      console.error('Missing or invalid Authorization header');
      return new Response(
        JSON.stringify({ error: 'Missing or invalid Authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const apiKey = authHeader.replace('Bearer ', '');

    // Parse request body
    const body: TrackingEventRequest = await req.json();
    // Self-reported source category from a form goal hit (attribution layer 1.5). Taken out of
    // the metadata here so it is never stored in tracking_events next to the session; it only
    // goes to record_conversion_event, which stores it after its own consent gate.
    let reportedChannel: string | null = null;
    if (body?.metadata && typeof body.metadata === 'object' && 'reported_channel' in body.metadata) {
      const v = body.metadata.reported_channel;
      delete body.metadata.reported_channel;
      reportedChannel = isReportedChannel(v) ? v : null;
    }
    console.log('Tracking event request:', {
      company_id: body.company_id,
      content_type: body.content_type,
      event_type: body.event_type
    });

    // Resolve the caller. Two accepted credentials:
    //  1. Account key (Bearer, matched by companies.api_key_hash) + body.company_id === company.id.
    //  2. Site key: a site's own tk_ tracking_id (Bearer) + body.company_id === that
    //     site's id (or its owner id). This makes the Site ID + Tracking ID shown in
    //     the dashboard work directly in the snippet. The owning company
    //     (companies.id == sites.user_id in this data model) is resolved server-side;
    //     the page view is still attributed to the right site by domain in ingest_pageview.
    let company: { id: string; is_active: boolean; consent_settings: any } | null = null;

    // deno-lint-ignore no-explicit-any
    const companyByKey = await findCompanyByAccountKey<any>(supabase, apiKey, 'id, name, is_active, consent_settings');

    if (companyByKey) {
      if (body.company_id !== companyByKey.id) {
        console.error('Company ID mismatch. Expected:', companyByKey.id, 'Got:', body.company_id);
        return new Response(
          JSON.stringify({ error: 'Company ID does not match API key' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      company = companyByKey;
    } else {
      // Fall back to a site's own tracking_id (any key format — tk_ or legacy base64).
      // Lets the Site ID + Tracking ID shown in the dashboard authenticate directly.
      const { data: site } = await supabase
        .from('sites')
        .select('id, user_id, is_active')
        .eq('tracking_id', apiKey)
        .maybeSingle();

      if (site && site.is_active && (body.company_id === site.id || body.company_id === site.user_id)) {
        const { data: ownerCompany } = await supabase
          .from('companies')
          .select('id, name, is_active, consent_settings')
          .eq('id', site.user_id)
          .maybeSingle();
        if (ownerCompany) {
          company = ownerCompany;
          body.company_id = ownerCompany.id; // normalize to the real company id for storage + rate limit
        }
      }
    }

    if (!company) {
      console.error('Invalid API key');
      return new Response(
        JSON.stringify({ error: 'Invalid API key' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!company.is_active) {
      console.error('Company is inactive:', company.id);
      return new Response(
        JSON.stringify({ error: 'Company account is inactive' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check consent settings
    const consentSettings = company.consent_settings || {};
    const allowedEventTypes = consentSettings.gdpr_settings?.allowed_event_types || ['view', 'click', 'conversion', 'submission', 'heatmap', 'form_session', 'content', 'interaction'];
    
    if (!allowedEventTypes.includes(body.event_type)) {
      console.log('Event type not allowed by consent settings:', body.event_type);
      return new Response(
        JSON.stringify({ 
          success: true, 
          event_id: null,
          message: 'Event type blocked by consent settings'
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Events other than page views are activity too: they keep the visit's tracking_sessions
    // row alive, so ingest_pageview does not split a visit whose page views are further apart
    // than the site's session timeout while the visitor kept interacting. Best-effort.
    const touchTrackingSession = async (siteId: string | null | undefined) => {
      if (!siteId || typeof body.session_id !== 'string' || !body.session_id) return;
      const at = body.timestamp ? new Date(body.timestamp) : new Date();
      const { error: touchError } = await supabase.rpc('touch_tracking_session', {
        p_site_id: siteId, p_session: body.session_id,
        p_at: (Number.isNaN(at.getTime()) ? new Date() : at).toISOString(),
      });
      if (touchError) console.error('touch_tracking_session failed (non-fatal):', touchError);
    };

    // One decision per request and site (memoized). The tracker sends only after its analytics
    // gate; the ledger can only tighten that (spec ADR-1, Review Focus 1).
    let geoMemo: Awaited<ReturnType<typeof resolveGeo>> | null = null;
    const requestGeo = async () => (geoMemo ??= await resolveGeo(req, { key: geoKey(), timeZone: body.metadata?.timezone }));
    const gateMemo = new Map<string, boolean>();
    const gate = async (siteId: string | null | undefined): Promise<boolean> => {
      if (!siteId) return false;
      const hit = gateMemo.get(siteId);
      if (hit !== undefined) return hit;
      // Shadow mode waits only for the site policy; geo, ledger and the log run in the background unless
      // the site has a customer Off (applied now, see jurisdictionGate).
      const drop = await jurisdictionGate(supabase, 'track-event', siteId, Deno.env.get('JURISDICTION_ENFORCE'), body.session_id).gate(async (ledger) => ({
        visitor: visitorFrom(await requestGeo()), purpose: 'statistics',
        signals: signalsFrom(ledger, { trackerGate: ['analytics'], gpcHeader: req.headers.get('sec-gpc') === '1' }),
        technique: { storage: 'session', identifiers: 'session' },
      }));
      gateMemo.set(siteId, drop);
      return drop;
    };
    const skippedJurisdiction = () => new Response(JSON.stringify({ success: true, skipped: 'jurisdiction' }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

    // Click/scroll heatmap points go to heatmap_data, which the dashboard, REST API and
    // MCP server read. Until 2026-10 this event type fell through the allow-list above
    // and was silently dropped, so heatmaps stopped receiving data after June 2026.
    // The tracker only sends these after analytics consent. Stored minimally: no IP,
    // no user agent, and the URL without query string or fragment.
    if (body.event_type === 'heatmap') {
      const m = body.metadata || {};
      const siteId = (body as { site_id?: string }).site_id;
      const { data: site } = siteId
        ? await supabase.from('sites').select('id').eq('id', siteId).eq('user_id', company.id).maybeSingle()
        : { data: null };
      const interaction = m.interaction_type === 'scroll' ? 'scroll' : m.interaction_type === 'click' ? 'click' : null;
      let url: string | null = null;
      try { const u = new URL(String(m.url)); url = u.origin + u.pathname; } catch { /* invalid URL */ }
      const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
      if (!site || !interaction || !url || int(m.x_coordinate) === null || int(m.y_coordinate) === null) {
        return new Response(JSON.stringify({ success: false, error: 'Invalid heatmap event' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      if (await gate(site.id)) return skippedJurisdiction();
      const { error: heatmapError } = await supabase.from('heatmap_data').insert({
        site_id: site.id,
        url,
        device_type: ['mobile', 'tablet', 'desktop'].includes(m.device_type) ? m.device_type : 'desktop',
        interaction_type: interaction,
        x_coordinate: int(m.x_coordinate),
        y_coordinate: int(m.y_coordinate),
        grid_x: int(m.grid_x),
        grid_y: int(m.grid_y),
        viewport_width: int(m.viewport_width),
        viewport_height: int(m.viewport_height),
        is_touch_device: m.is_touch_device === true,
      });
      if (heatmapError) {
        console.error('Failed to insert heatmap point:', heatmapError);
        return new Response(JSON.stringify({ success: false, error: 'Failed to store heatmap point' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      await touchTrackingSession(site.id);
      return new Response(JSON.stringify({ success: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Form sessions (field focus / completion / abandonment from the tracker) and SentriSK
    // iframe submits feed form_sessions + form_analytics, which the Forms tab reads. Until
    // 2026-10 form_session was not on the allow-list and was dropped. Only counts and field
    // names are stored, never field values.
    const resolveOwnedSite = async () => {
      const siteId = (body as { site_id?: string }).site_id;
      if (!siteId) return null;
      const { data } = await supabase.from('sites').select('id').eq('id', siteId).eq('user_id', company!.id).maybeSingle();
      return data?.id ?? null;
    };
    const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

    // Funnel engine: one session_events row per funnel-relevant event. Only after the parent write
    // succeeded and the gate passed; in the background, never on the response path.
    const writeSessionEvent = (siteId: string | null | undefined) => {
      try {
        if (!siteId || typeof body.session_id !== 'string' || !body.session_id) return;
        const ev = sessionEventFrom(body);
        if (ev) runShadow(recordSessionEvent(supabase, siteId, body.session_id, ev));
      } catch (e) {
        // Never let a mapping bug turn an already-successful parent write into a 500.
        console.error('writeSessionEvent failed (non-fatal):', (e as Error)?.message ?? e);
      }
    };

    if (body.event_type === 'form_session') {
      const m = body.metadata || {};
      const siteId = await resolveOwnedSite();
      const status = m.status === 'completed' || m.status === 'abandoned' ? m.status : null;
      if (!siteId || !status || typeof m.form_id !== 'string' || !m.form_id) {
        return new Response(JSON.stringify({ success: false, error: 'Invalid form_session event' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      if (await gate(siteId)) return skippedJurisdiction();
      const fieldData = Array.isArray(m.field_data) ? m.field_data : [];
      const { error: formError } = await supabase.rpc('record_form_session', {
        p_site_id: siteId,
        p_session_id: body.session_id ?? null,
        p_form_id: m.form_id,
        p_form_name: typeof m.form_name === 'string' ? m.form_name : null,
        p_form_type: typeof m.form_type === 'string' ? m.form_type : 'custom',
        p_status: status,
        p_duration_seconds: num(m.duration_seconds),
        p_fields_completed: num(m.fields_completed),
        p_total_fields: num(m.total_fields),
        p_error_count: fieldData.reduce((sum: number, f: { errors?: unknown }) => sum + (num(f?.errors) ?? 0), 0),
        p_device_type: typeof m.device_type === 'string' ? m.device_type : null,
      });
      if (formError) {
        console.error('Failed to record form session:', formError);
        return new Response(JSON.stringify({ success: false, error: 'Failed to store form session' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      // An abandonment is sent on page hide, which is not activity.
      if (status === 'completed') await touchTrackingSession(siteId);
      writeSessionEvent(siteId);
      return new Response(JSON.stringify({ success: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Nav / button / link / element clicks → user_interactions (Navigation, Important
    // interactions, Content tracking, MCP). Until 2026-11 'interaction' was not on the
    // allow-list and was dropped, so the table stayed empty. The tracker sends these only
    // after the visitor's analytics choice (hasInteractionConsent), in every tracking mode;
    // the aggregate beacon never sends them. The RPC attaches the click to the visit's page
    // view and stores nothing when the visit has none. Not kept in tracking_events.
    if (body.event_type === 'interaction') {
      const siteId = await resolveOwnedSite();
      const clean = sanitizeInteraction(body.metadata);
      if (!siteId || !clean || typeof body.session_id !== 'string' || !body.session_id) {
        return new Response(JSON.stringify({ success: false, error: 'Invalid interaction event' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      if (await gate(siteId)) return skippedJurisdiction();
      const at = body.timestamp ? new Date(body.timestamp) : new Date();
      const { data: interactionId, error: interactionError } = await supabase.rpc('record_user_interaction', {
        p_site_id: siteId,
        p_session: body.session_id,
        p_url: typeof body.metadata?.url === 'string' ? body.metadata.url : null,
        p_type: clean.interaction_type,
        p_element_tag: clean.element_tag,
        p_element_id: clean.element_id,
        p_element_class: clean.element_class,
        p_element_text: clean.element_text,
        p_element_href: clean.element_href,
        p_x: null,
        p_y: null,
        p_scroll: null,
        p_at: (Number.isNaN(at.getTime()) ? new Date() : at).toISOString(),
      });
      if (interactionError) {
        console.error('Failed to record interaction:', interactionError);
        return new Response(JSON.stringify({ success: false, error: 'Failed to store interaction' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      await touchTrackingSession(siteId);
      return new Response(JSON.stringify({ success: true, stored: !!interactionId }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Content elements marked data-cortiq-content: batched impressions and clicks from the
    // tracker (5.5.6+) → today's content_performance counters. Aggregates only.
    if (body.event_type === 'content') {
      const siteId = await resolveOwnedSite();
      const items = Array.isArray(body.metadata?.items) ? body.metadata.items.slice(0, 50) : [];
      if (!siteId || items.length === 0) {
        return new Response(JSON.stringify({ success: false, error: 'Invalid content event' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      if (await gate(siteId)) return skippedJurisdiction();
      const { error: contentError } = await supabase.rpc('record_content_metrics', { p_site_id: siteId, p_items: items });
      if (contentError) {
        console.error('Failed to record content metrics:', contentError);
        return new Response(JSON.stringify({ success: false, error: 'Failed to store content metrics' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      await touchTrackingSession(siteId);
      return new Response(JSON.stringify({ success: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // A SentriSK submit is also kept as a conversion event below; here it is counted as a
    // completed form. Starts are not visible inside the cross-origin iframe.
    if (body.event_type === 'conversion' && body.metadata?.form_provider === 'sentrisk'
        && typeof body.metadata.form_id === 'string') {
      const siteId = await resolveOwnedSite();
      if (await gate(siteId)) return skippedJurisdiction();
      if (siteId) {
        const { error: sentriskError } = await supabase.rpc('record_form_session', {
          p_site_id: siteId, p_session_id: body.session_id ?? null, p_form_id: body.metadata.form_id,
          p_form_name: `SentriSK Form (${body.metadata.form_id.replace(/^sentrisk_/, '').slice(0, 8)}...)`,
          p_form_type: 'sentrisk', p_status: 'completed', p_duration_seconds: 0,
          p_fields_completed: 0, p_total_fields: 0, p_error_count: 0,
          p_device_type: typeof body.metadata.device_type === 'string' ? body.metadata.device_type : null,
        });
        if (sentriskError) console.error('SentriSK form session failed (non-fatal):', sentriskError);
      }
    }

    // Conversions into conversion_events (Attribution, Goals health, conversion counts in
    // Locations/Campaigns, HubSpot → Google Ads). Sources: a goal hit the tracker reports
    // (goal_id), a SentriSK submit, an iframe formSubmit/lead postMessage, or a
    // data-wfa-conversion element in cookieless mode (server_record; in full mode
    // record-conversion already stores it, with the click-ID context).
    if (body.event_type === 'conversion') {
      const m = body.metadata || {};
      const siteId = await resolveOwnedSite();
      if (await gate(siteId)) return skippedJurisdiction();
      if (siteId) {
        let conv: { name: string; type: string; selector: string | null; value: number | null } | null = null;
        if (typeof m.goal_id === 'string') {
          const { data: siteRow } = await supabase.from('sites').select('conversion_goals').eq('id', siteId).maybeSingle();
          const goal = normalizeGoals(siteRow?.conversion_goals).find((g) => g.id === m.goal_id);
          if (goal) conv = { name: goal.name, type: goal.type, selector: goal.selector, value: num(goal.value) };
        } else if (m.form_provider === 'sentrisk') {
          conv = { name: 'SentriSK form', type: 'form_submission', selector: typeof m.form_id === 'string' ? m.form_id : null, value: null };
        } else if (m.conversion_type === 'form_submit' || m.conversion_type === 'lead_created') {
          conv = { name: m.conversion_type === 'form_submit' ? 'Embedded form' : 'Lead', type: 'form_submission', selector: null, value: null };
        } else if (m.server_record === true) {
          conv = { name: String(body.content_id || 'Conversion').slice(0, 200), type: 'conversion',
                   selector: typeof m.form_id === 'string' ? m.form_id : null, value: num(m.value) };
        }
        if (conv) {
          // Only a form goal carries a self-reported source; the SQL checks consent and policy version.
          const reported = typeof m.goal_id === 'string' && conv.type === 'form_submission' ? reportedChannel : null;
          const { error: convError } = await supabase.rpc('record_conversion_event', {
            p_site_id: siteId, p_session: body.session_id ?? null, p_event_name: conv.name,
            p_event_type: conv.type, p_selector: conv.selector, p_value: conv.value,
            ...(reported && { p_reported_channel: reported }),
          });
          if (convError) console.error('record_conversion_event failed (non-fatal):', convError);
        }
      }
    }

    // Generate UUID from content_id if it's not already a UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let contentIdUuid = body.content_id;
    
    if (!uuidRegex.test(body.content_id)) {
      // Generate a consistent UUID v5 from the content_id string
      const encoder = new TextEncoder();
      const data = encoder.encode(body.content_id);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
      
      // Format as valid UUID v5 with proper version (5) and variant (8-b) bits
      const p1 = hashHex.slice(0, 8);
      const p2 = hashHex.slice(8, 12);
      const p3 = '5' + hashHex.slice(13, 16); // Version 5
      const p4Char = parseInt(hashHex.slice(16, 17), 16);
      const p4Variant = ((p4Char & 0x3) | 0x8).toString(16); // Variant bits: 10xx
      const p4 = p4Variant + hashHex.slice(17, 20);
      const p5 = hashHex.slice(20, 32);
      
      contentIdUuid = `${p1}-${p2}-${p3}-${p4}-${p5}`;
    }

    // Prepare metadata with anonymization
    let metadata = body.metadata || {};
    
    // Never store a full client IP from event metadata: drop it when the site asks
    // for anonymisation, otherwise keep only the network part.
    if (metadata.ip_address) {
      if (consentSettings.anonymize_ip) delete metadata.ip_address;
      else metadata.ip_address = anonymizeIP(String(metadata.ip_address));
    }
    
    if (!consentSettings.gdpr_settings?.store_user_agent) {
      delete metadata.user_agent;
    }
    
    const referrer = storedReferrer(metadata.referrer, consentSettings.gdpr_settings);
    if (referrer) metadata.referrer = referrer;
    else delete metadata.referrer;

    // Rate limiting check (simple version - 10k events per hour)
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count } = await supabase
      .from('tracking_events')
      .select('*', { count: 'exact', head: true })
      .eq('company_id', company.id)
      .gte('created_at', oneHourAgo);

    if (count && count >= 10000) {
      console.error('Rate limit exceeded for company:', company.id);
      return new Response(
        JSON.stringify({ error: 'Rate limit exceeded (10,000 events/hour)' }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // The event's site, for per-site reports such as custom dimensions. Matched by the page
    // URL's domain (as the page-view bridge below needs), else the site_id the tracker sent.
    // Normalize IDN/host form to punycode so domain resolution matches sites.domain.
    // Browsers send location.href with the Unicode host (e.g. "båtguide.nu"); the
    // WHATWG URL parser rewrites it to "xn--btguide-exa.nu" as stored.
    let pageUrl: string | null = typeof metadata.url === 'string' ? metadata.url : null;
    if (pageUrl) { try { pageUrl = new URL(pageUrl).href; } catch { /* keep raw */ } }
    let domainSiteId: string | null = null;
    let foreignSiteId: string | null = null;
    try {
      // TENANT GUARD: resolve_site_by_domain routes purely by the URL's domain. Without an
      // ownership check, any caller with a valid credential could set metadata.url to
      // another customer's domain and forge data into that tenant's dashboard. Confirm the
      // site belongs to the authenticated company (companies.id == sites.user_id).
      if (pageUrl) {
        const { data: resolvedSiteId } = await supabase.rpc('resolve_site_by_domain', { p_url: pageUrl });
        if (resolvedSiteId) {
          const { data: siteRow } = await supabase
            .from('sites')
            .select('user_id')
            .eq('id', resolvedSiteId)
            .maybeSingle();
          if (!!siteRow && siteRow.user_id === company.id) domainSiteId = resolvedSiteId;
          else foreignSiteId = resolvedSiteId;
        }
      }
    } catch (resolveErr) {
      console.error('site resolution failed (non-fatal):', resolveErr);
    }
    const eventSiteId = domainSiteId ?? await resolveOwnedSite();
    if (await gate(eventSiteId)) return skippedJurisdiction();

    // Insert tracking event
    const { data: event, error: insertError } = await supabase
      .from('tracking_events')
      .insert({
        company_id: body.company_id,
        site_id: eventSiteId,
        content_type: body.content_type,
        content_id: contentIdUuid, // Use generated UUID
        event_type: body.event_type,
        platform: body.platform || 'unknown',
        session_id: body.session_id,
        metadata: {
          ...metadata,
          original_content_id: body.content_id // Store original for reference
        },
        timestamp: body.timestamp ? new Date(body.timestamp).toISOString() : new Date().toISOString()
      })
      .select('id')
      .single();

    if (insertError) {
      console.error('Failed to insert tracking event:', insertError);
      return new Response(
        JSON.stringify({ error: 'Failed to insert tracking event', details: insertError }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Tracking event inserted successfully:', event.id);

    // Bridge page views into the dashboard's analytics model (page_views /
    // tracking_sessions). The client posts page views here as content_type='page',
    // but the dashboard reads page_views, keyed by the real sites.id — which
    // ingest_pageview resolves from the URL's domain. Best-effort: never fail the
    // event if the bridge errors.
    let viewSiteId: string | null = null;
    let pageViewFailed = false;
    let goalsForTracker: ReturnType<typeof clientGoals> | undefined;
    let sessionTimeoutMinutes: number | undefined;
    let reportedChannelForTracker: { field: string; map: Record<string, string> } | undefined;
    if (body.event_type !== 'view') {
      try { await touchTrackingSession(eventSiteId); } catch (touchErr) { console.error('touch failed (non-fatal):', touchErr); }
    }
    if (body.content_type === 'page' && body.event_type === 'view') {
      try {
        // ingest_pageview routes by the URL's domain, so it only runs for a domain-matched
        // site owned by the caller (see the tenant guard above).
        if (domainSiteId) {
          viewSiteId = domainSiteId;
          const ua = browserAndOs(req.headers.get('user-agent'));
          const geo = await requestGeo();
          const pageView = {
            p_url: pageUrl,
            p_session: body.session_id ?? null,
            p_device: metadata.device_type ?? null,
            p_referrer: metadata.referrer ?? null,
            p_viewed_at: body.timestamp ? new Date(body.timestamp).toISOString() : new Date().toISOString(),
            // Signed Cloudflare geo via the CortIQ Worker, else the browser time zone
            // (resolveGeo, spec 2026-11-18 phase 2). Region only for US/CA; no IP is stored.
            p_country: geo.country,
            p_region: geo.region,
            p_geo_source: geo.source,
            // Browser and OS families only (no versions); the User-Agent itself is not stored.
            p_browser: ua.browser,
            p_os: ua.os,
          };
          // One retry; a page view that still cannot be stored is counted, so the gap shows in the dashboard.
          let { error: viewError } = await supabase.rpc('ingest_pageview', pageView);
          if (viewError) ({ error: viewError } = await supabase.rpc('ingest_pageview', pageView));
          if (viewError) {
            pageViewFailed = true;
            console.error('page view not stored:', viewError);
            const { error: countError } = await supabase.rpc('record_ingest_failure', { p_site_id: domainSiteId, p_kind: 'page_view' });
            if (countError) console.error('page view failure not counted:', countError);
          }
        } else if (foreignSiteId) {
          console.warn('page_view bridge: domain-resolved site not owned by caller; skipping', {
            company_id: company.id, resolved_site: foreignSiteId,
          });
        }
      } catch (bridgeErr) {
        console.error('page_view bridge failed (non-fatal):', bridgeErr);
      }

      // Conversion goals: page_visit goals are matched here; form/click goals go back to
      // the tracker, which needs the DOM to evaluate their selectors.
      if (viewSiteId && pageUrl) {
        try {
          const { data: siteRow } = await supabase.from('sites').select('conversion_goals').eq('id', viewSiteId).maybeSingle();
          const goals = normalizeGoals(siteRow?.conversion_goals);
          for (const goal of matchPageVisitGoals(goals, pageUrl)) {
            const { error: convError } = await supabase.rpc('record_conversion_event', {
              p_site_id: viewSiteId, p_session: body.session_id ?? null, p_event_name: goal.name,
              p_event_type: 'page_visit', p_selector: goal.selector, p_value: num(goal.value),
            });
            if (convError) console.error('page_visit goal failed (non-fatal):', convError);
          }
          goalsForTracker = clientGoals(goals);
        } catch (goalErr) {
          console.error('conversion goals failed (non-fatal):', goalErr);
        }
      }

      // The site's session timeout for the tracker, which rotates its session id after this
      // many minutes without activity. Its own query: before the column exists (migration
      // 20261120000001) it errors and the tracker keeps 30, while goals still work.
      if (viewSiteId) {
        try {
          const { data: timeoutRow, error: timeoutError } = await supabase
            .from('sites').select('session_timeout_minutes').eq('id', viewSiteId).maybeSingle();
          sessionTimeoutMinutes = normalizeSessionTimeout(timeoutError ? null : timeoutRow?.session_timeout_minutes);
        } catch (_) {
          sessionTimeoutMinutes = normalizeSessionTimeout(null);
        }

        // Self-reported source field for the tracker (full mode only, and only once the site set
        // the policy version its updated banner sends). Its own query, like the timeout above.
        try {
          const { data: rcRow, error: rcError } = await supabase.from('sites')
            .select('tracking_mode, reported_channel_policy_version, reported_channel_form_field, reported_channel_form_map')
            .eq('id', viewSiteId).maybeSingle();
          if (!rcError && rcRow && rcRow.tracking_mode !== 'cookieless'
              && rcRow.reported_channel_policy_version && rcRow.reported_channel_form_field) {
            reportedChannelForTracker = {
              field: String(rcRow.reported_channel_form_field),
              map: cleanChannelMap(rcRow.reported_channel_form_map),
            };
          }
        } catch (_) {
          reportedChannelForTracker = undefined;
        }
      }
    }

    // After the page-view bridge: ingest_pageview creates the tracking_sessions row record_session_event needs.
    writeSessionEvent(viewSiteId ?? eventSiteId);

    return new Response(
      JSON.stringify({
        success: true,
        event_id: event.id,
        ...(pageViewFailed && { page_view_stored: false }),
        ...(goalsForTracker && { goals: goalsForTracker }),
        ...(sessionTimeoutMinutes !== undefined && { session_timeout_minutes: sessionTimeoutMinutes }),
        ...(reportedChannelForTracker && { reported_channel: reportedChannelForTracker }),
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Error in track-event function:', error);
    return new Response(
      JSON.stringify({ error: 'Internal server error', details: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
