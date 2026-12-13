// Server-side pass over observations and finding evidence before storage. The probe already sanitises; this
// covers fetch observations, older probe sources and anything a future field adds (spec §11, AC16).
import { makeSanitiser } from './url-sanitise.js';
import type { BrowserObservation, FetchObservation, PageMeta, StateObservation } from './types.ts';

const { sanitiseUrl, sanitiseText, sanitisePageMeta, sanitiseIdentifierName } = makeSanitiser();

// Mirrors the `st` helper inside browser-probe.js's sanitiseProbeOutput — kept separate because that one runs
// inside the serialised probe and must stay self-contained. Checked for parity in
// tracking-check-sanitise-observation.test.mjs; keep both in sync when a state field changes.
// `identifiers` carries booleans unchanged, but `name` (I-2: a cookie/storage key, published verbatim on the
// public risk section) goes through `sanitiseIdentifierName` on both sides; `pageMeta` goes through
// `makeSanitiser().sanitisePageMeta` on both sides.
function sanitiseState(s: StateObservation): StateObservation {
  return {
    ...s,
    error: s.error == null ? s.error : sanitiseText(s.error),
    requests: Array.isArray(s.requests) ? s.requests.map((r) => ({ ...r, url: sanitiseUrl(r.url), ...(r.initiator && r.initiator !== 'page' ? { initiator: sanitiseUrl(r.initiator) } : {}) })) : s.requests,
    cspViolations: Array.isArray(s.cspViolations) ? s.cspViolations.map((v) => ({ ...v, blockedUrl: sanitiseUrl(v.blockedUrl) })) : s.cspViolations,
    ...(s.scripts ? { scripts: Array.isArray(s.scripts) ? s.scripts.map((x) => ({ ...x, url: sanitiseUrl(x.url) })) : s.scripts } : {}),
    ...(s.identifiers ? { identifiers: s.identifiers.map((k) => ({ ...k, name: sanitiseIdentifierName(k.name) ?? '' })) } : {}),
  };
}

// A probe can return malformed data (a failed/partial run); sanitisation must not throw on that — the
// unsanitised shape is still caught (and surfaced to the user) downstream, in assess() or the report.
export function sanitiseObservation<T extends FetchObservation | BrowserObservation>(o: T): T {
  if ('states' in o) {
    const b = o as BrowserObservation;
    return {
      ...b, url: sanitiseUrl(b.url), states: Array.isArray(b.states) ? b.states.map(sanitiseState) : b.states,
      ...('pageMeta' in b ? { pageMeta: sanitisePageMeta(b.pageMeta) as PageMeta | null } : {}),
    } as T;
  }
  const f = o as FetchObservation;
  return {
    // f.csp / f.cspReportOnly pass through unsanitised (via ...f): CSP directives list hosts/keywords, never
    // query values, emails or tokens, so there is nothing in them for this pass to mask.
    ...f, requestedUrl: sanitiseUrl(f.requestedUrl), finalUrl: sanitiseUrl(f.finalUrl),
    hops: Array.isArray(f.hops) ? f.hops.map((h) => ({ ...h, url: sanitiseUrl(h.url) })) : f.hops,
    error: f.error == null ? f.error : sanitiseText(f.error),
  } as T;
}

export function sanitiseFindingEvidence(e: { pages: string[]; details: string[] }) {
  return { ...e, pages: e.pages.map((p) => sanitiseText(p)), details: (e.details ?? []).map((d) => sanitiseText(d)) };
}
