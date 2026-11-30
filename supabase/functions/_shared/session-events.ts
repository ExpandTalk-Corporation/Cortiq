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

// deno-lint-ignore no-explicit-any
export function sessionEventFrom(body: { event_type?: unknown; content_type?: unknown; metadata?: any; timestamp?: unknown }, now = Date.now()): SessionEvent | null {
  const m = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
  // Ruling F3: use the server's receive time, not body.timestamp. The client clock can be
  // skewed (misorders funnel steps) and can miss the tracking_sessions window that
  // record_session_event resolves by `started_at <= p_at + 5 s`. Task 6 (ecommerce) agrees:
  // both pass server time so steps from different endpoints stay in order.
  const at = new Date(now).toISOString();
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
