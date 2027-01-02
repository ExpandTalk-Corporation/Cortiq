// The visitor's choice as another consent tool reported it to the tracker (Cookiebot, or a Google Consent Mode
// "update"). CortIQ's own banner leaves a row in cookie_consents; other tools leave nothing here, so conversions
// on those sites were refused. The tracker now sends the choice in the same request as the data it covers.
//
// It is what the browser reported, not CortIQ's own record of the choice: the site owner's consent tool holds that.
// A yes here never lifts a no in cookie_consents; a later no in either place wins (readSessionConsentRow). These rows
// never count in acceptance statistics.

// deno-lint-ignore-file no-explicit-any

export const EXTERNAL_CONSENT_SOURCES = ['cookiebot', 'google_consent_mode'] as const;
export interface ReportedConsent { source: typeof EXTERNAL_CONSENT_SOURCES[number]; analytics: boolean; marketing: boolean }

/** Null for anything but the exact shape: an unclear report is no report. */
export function parseReportedConsent(raw: unknown): ReportedConsent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!EXTERNAL_CONSENT_SOURCES.includes(r.source as any)) return null;
  if (typeof r.analytics !== 'boolean' || typeof r.marketing !== 'boolean') return null;
  return { source: r.source as ReportedConsent['source'], analytics: r.analytics, marketing: r.analytics && r.marketing };
}

/** Stores the report. A failed write is logged and changes nothing: the consent check that follows then refuses. */
export async function storeReportedConsent(
  client: any, siteId: string, sessionId: string, raw: unknown, gpc: boolean, updateOnly = false,
): Promise<void> {
  const reported = parseReportedConsent(raw);
  if (!reported || !sessionId || sessionId.length > 255) return;
  try {
    const { error } = await client.rpc('record_session_consent_signal', {
      p_site_id: siteId, p_session_id: sessionId, p_analytics: reported.analytics,
      p_marketing: reported.marketing && !gpc, p_source: reported.source, p_gpc: gpc, p_update_only: updateOnly,
    });
    if (error) console.error('external consent not stored:', error.code ?? error.message);
  } catch (e) {
    console.error('external consent not stored:', (e as Error).message);
  }
}

export interface SessionConsentRow {
  consent_given: unknown; consent_types: any; expires_at: unknown; gpc_signal?: unknown;
}

/**
 * The session's consent: CortIQ's own banner row, tightened by a later refusal from another tool; else that tool's
 * report in the same shape.
 * Never filters expired or denied rows before choosing: that could bring back an older grant after a withdrawal.
 */
export async function readSessionConsentRow(client: any, siteId: string, sessionId: string): Promise<{ data: SessionConsentRow | null; error: unknown }> {
  const own = await client.from('cookie_consents')
    .select('consent_given, consent_types, gpc_signal, expires_at, updated_at')
    .eq('site_id', siteId).eq('session_id', sessionId)
    .order('updated_at', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1).maybeSingle();
  if (own.error) return { data: null, error: own.error };
  const other = await client.from('session_consent_signals')
    .select('analytics, marketing, gpc_signal, expires_at, updated_at')
    .eq('site_id', siteId).eq('session_id', sessionId).maybeSingle();
  if (other.error) return { data: null, error: other.error };
  const s = other.data;
  const usable = s && typeof s.analytics === 'boolean' && typeof s.marketing === 'boolean';
  if (own.data) {
    const types = own.data.consent_types;
    // Not provably older than the banner's row: it counts.
    const later = usable && !(Date.parse(s.updated_at) < Date.parse(own.data.updated_at));
    const gpc = own.data.gpc_signal === true || (usable && s.gpc_signal === true);
    if (!later || !types || typeof types !== 'object') return { data: { ...own.data, gpc_signal: gpc }, error: null };
    return {
      data: {
        ...own.data, gpc_signal: gpc,
        consent_types: { ...types, ...(s.analytics ? {} : { analytics: false }), ...(s.marketing ? {} : { marketing: false }) },
      },
      error: null,
    };
  }
  if (!usable) return { data: null, error: null };
  return {
    data: {
      consent_given: s.analytics || s.marketing,
      consent_types: { analytics: s.analytics, marketing: s.marketing, preferences: false },
      gpc_signal: s.gpc_signal, expires_at: s.expires_at,
    },
    error: null,
  };
}
