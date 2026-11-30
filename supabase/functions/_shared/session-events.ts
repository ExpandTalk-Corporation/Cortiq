// One session_events row per funnel-relevant event (funnel engine, spec
// docs/superpowers/specs/2026-11-29-funnel-engine-design.md). Callers run recordSessionEvent inside runShadow,
// after their own write succeeded and after their jurisdiction gate.
import { cleanProps, eventNameFrom, pagePathFrom } from './session-event-props.js';

export type SessionEvent = {
  name: string;
  pagePath: string | null;
  props: Record<string, string | number | boolean>;
  at: string;
  scope: 'tab' | 'page' | null;
};

/** body.timestamp when present and valid (same rule track-event uses for ingest_pageview's
 * p_viewed_at and touch_tracking_session), else the server's receive time. Never throws. */
function clientOrServerTime(ts: unknown, now: number): string {
  if (ts !== undefined && ts !== null) {
    const d = new Date(ts as number | string);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(now).toISOString();
}

// deno-lint-ignore no-explicit-any
export function sessionEventFrom(body: { event_type?: unknown; content_type?: unknown; metadata?: any; timestamp?: unknown }, now = Date.now()): SessionEvent | null {
  const m = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
  // Revised ruling F3: use the same clock as tracking_sessions (ingest_pageview's p_viewed_at,
  // touch_tracking_session), or record_session_event's started_at/last_activity lookup misses it.
  // No ±5 min clamp here — a clamp would desync this event's `at` from the session row's own clock.
  const at = clientOrServerTime(body.timestamp, now);
  let name: string | null = null;
  let base: Record<string, unknown> = {};
  if (body.event_type === 'view' && body.content_type === 'page') name = 'page_view';
  else if (body.event_type === 'click') name = 'click';
  else if (body.event_type === 'conversion') {
    name = 'conversion';
    const type = eventNameFrom(m.conversion_type);
    if (type) base = { conversion_type: type };
  } else if (body.event_type === 'form_session') {
    if (m.status === 'completed') name = 'form_submit';
    else if (m.status === 'abandoned') name = 'form_abandon';
    if (name) {
      base = typeof m.form_id === 'string' ? { form_id: m.form_id } : {};
      return {
        name, pagePath: pagePathFrom(m.url), props: cleanProps(base) ?? {},
        at, scope: m.session_scope === 'tab' || m.session_scope === 'page' ? m.session_scope : null,
      };
    }
  }
  if (!name) return null;
  const extra = cleanProps(m.props) ?? {};
  return {
    name,
    pagePath: pagePathFrom(m.url),
    props: cleanProps({ ...extra, ...base }) ?? {},
    at,
    scope: m.session_scope === 'tab' || m.session_scope === 'page' ? m.session_scope : null,
  };
}

// deno-lint-ignore no-explicit-any
export async function recordSessionEvent(client: any, siteId: string, sessionId: string, ev: SessionEvent): Promise<void> {
  try {
    const { error } = await client.rpc('record_session_event', {
      p_site_id: siteId, p_session: sessionId, p_at: ev.at, p_event_name: ev.name,
      p_page_path: ev.pagePath, p_props: ev.props, p_session_scope: ev.scope,
    });
    if (error) console.error('record_session_event failed (non-fatal):', error.message ?? error);
  } catch (e) {
    console.error('record_session_event failed (non-fatal):', (e as Error)?.message);
  }
}
