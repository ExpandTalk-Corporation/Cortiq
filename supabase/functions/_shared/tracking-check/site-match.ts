// supabase/functions/_shared/tracking-check/site-match.ts
// Links a Tracking Check run to one of the run owner's sites by host (spec 2026-12-12 §3.3: site_id only from the
// run). URL() normalises case and IDN (punycode); "www." and the port are dropped. Exactly one match, else null.
export function normHost(input: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `http://${input}`);
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    return h.includes('.') ? h : null;
  } catch { return null; }
}

export function matchSite<T extends { id: string; domain: string }>(sites: readonly T[], targetUrl: string): T | null {
  const want = normHost(targetUrl);
  if (!want) return null;
  const hits = sites.filter((s) => normHost(s.domain) === want);
  return hits.length === 1 ? hits[0] : null;
}
