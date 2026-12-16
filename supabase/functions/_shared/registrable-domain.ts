// Is a URL on the site's own domain (the domain itself, www or a subdomain)? Hostnames are compared in punycode.
// Deliberately conservative: no public-suffix list, so only exact suffix matches on the stored site domain count.
// This is safe without a public-suffix list because the comparison target (siteDomain) is always the trusted
// domain already stored on the site record, not an arbitrary host being classified on its own — unlike the
// approximate eTLD+1 grouping in tracking-check/assess/util.ts (`siteKey`), which infers a registrable domain
// from an arbitrary unknown host and would be the wrong tool for a security boundary like this one.
function host(v: string): string | null {
  try { return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.replace(/\.+$/, '').toLowerCase(); } catch { return null; }
}

export function sameRegistrableDomain(siteDomain: string, url: string): boolean {
  const site = host(siteDomain)?.replace(/^www\./, '');
  const target = host(url);
  if (!site || !target || !site.includes('.')) return false;
  return target === site || target.endsWith(`.${site}`);
}
