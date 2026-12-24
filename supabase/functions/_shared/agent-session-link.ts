// agent-telemetry stores spans from the customer's own AI agents. Only one field is about a website visitor: the link
// from a span to a visit (web_session_id). This module decides whether that link may be stored; the span itself is
// kept either way.
//
// A link is stored only when the id is a visit CortIQ already has on one of the account's own sites, that visit did
// not send Global Privacy Control or refuse analytics, and the site has not turned statistics or conversions Off.
// Everything else, a failed lookup included, stores no link.
import type { SupabaseClient } from './supabase.ts';
import { cachedSitePolicy, decideAndLog, readLedger, signalsFrom } from './jurisdiction-edge.ts';

export const MAX_LINKS = 500;
const CHUNK = 100;
const SESSION_RE = /^[\x21-\x7e]{1,255}$/;
const PURPOSES = ['statistics', 'conversion'] as const;

export interface LinkedSpan {
  web_session_id: string | null;
  /** True when the sender named the visit itself; false when it is only the conversation id used as a fallback. */
  web_session_explicit: boolean;
  gen_ai_conversation_id: string | null;
  attributes: Record<string, unknown>;
}

/** 'allowed' or 'refused' per id that is a visit on the account's sites; an unknown id is absent. */
export async function sessionLinks(
  client: SupabaseClient, companyId: string, ids: Iterable<unknown>, flag: string | null | undefined,
): Promise<Map<string, 'allowed' | 'refused'>> {
  const out = new Map<string, 'allowed' | 'refused'>();
  const wanted = [...new Set([...ids].filter((v): v is string => typeof v === 'string' && SESSION_RE.test(v)))].slice(0, MAX_LINKS);
  if (wanted.length === 0) return out;
  try {
    const sites = await client.from('sites').select('id').eq('user_id', companyId);
    if (sites.error) throw new Error('sites');
    const siteIds = ((sites.data ?? []) as { id: string }[]).map((s) => s.id);
    if (siteIds.length === 0) return out;
    for (let i = 0; i < wanted.length; i += CHUNK) {
      const found = await client.from('tracking_sessions').select('session_id, site_id')
        .in('site_id', siteIds).in('session_id', wanted.slice(i, i + CHUNK));
      if (found.error) throw new Error('tracking_sessions');
      await Promise.all(((found.data ?? []) as { session_id: string; site_id: string }[]).map(async (s) => {
        const ledger = await readLedger(client, s.site_id, s.session_id);
        let ok = ledger?.gpc !== true && ledger?.analytics !== false;
        const policy = await cachedSitePolicy(client, s.site_id);
        for (const purpose of PURPOSES) {
          const d = await decideAndLog(client, 'agent-telemetry', s.site_id, {
            visitor: { country: null, region: null, geoSource: 'unknown' }, purpose,
            signals: signalsFrom(ledger, { trackerGate: [], gpcHeader: false }),
            technique: { storage: 'none', identifiers: 'session' },
          }, policy, flag);
          if (d.drop) ok = false;
        }
        // The same id on two sites: one refusal is enough.
        out.set(s.session_id, ok && out.get(s.session_id) !== 'refused' ? 'allowed' : 'refused');
      }));
    }
    return out;
  } catch (e) {
    console.error('agent-telemetry: visit links not stored, lookup failed:', (e as Error)?.message);
    return new Map();
  }
}

/** The span with its visit link kept or removed everywhere it can occur. */
export function applySessionLink<T extends LinkedSpan>(span: T, links: Map<string, 'allowed' | 'refused'>): T {
  const id = span.web_session_id;
  const { 'cortiq.web_session_id': _own, ...attributes } = span.attributes;
  const state = id ? links.get(id) : undefined;
  if (!id || state === 'allowed') return { ...span, attributes };
  // A conversation id that is the visitor's id goes too; the customer's own conversation id stays.
  const conversationIsVisit = span.gen_ai_conversation_id === id && (state === 'refused' || span.web_session_explicit);
  if (conversationIsVisit) delete attributes['gen_ai.conversation_id'];
  return { ...span, attributes, web_session_id: null, gen_ai_conversation_id: conversationIsVisit ? null : span.gen_ai_conversation_id };
}
