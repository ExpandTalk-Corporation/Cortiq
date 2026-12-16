// Pure renderer for the install snippet. trackingSnippet.ts supplies the sources via Vite ?raw
// imports; the foundation tests read them from disk.

/**
 * How the site collects consent:
 * - `own-cmp`: the site's own banner (Cookiebot, Google Consent Mode, a CMP) — the loader reads it.
 * - `cortiq-banner`: adds the CortIQ banner (public/consent-banner.js) in front of the loader.
 * - `none`: no banner. Only the consent-free aggregate beacon; requires sites.aggregate_measurement.
 */
export type ConsentSetup = 'own-cmp' | 'cortiq-banner' | 'none';

/** Languages consent-banner.js ships. `auto` picks from <html lang> (no data-lang attribute). */
export const BANNER_LANGUAGES = ['auto', 'sv', 'en', 'de', 'fr', 'pt', 'nl', 'nb', 'da', 'fi', 'pl', 'it', 'es', 'is'] as const;
export type BannerLanguage = typeof BANNER_LANGUAGES[number];

/**
 * The banner file a site loads: a fixed language gets consent-banner.<lang>.js with only its own texts
 * (scripts/banner-languages.mjs); `auto` needs every language, minified.
 */
export function bannerFile(language: BannerLanguage | undefined): string {
  return language && language !== 'auto' && (BANNER_LANGUAGES as readonly string[]).includes(language)
    ? `consent-banner.${language}.js`
    : 'consent-banner.min.js';
}

export interface TrackingSnippetOptions {
  apiUrl: string;
  siteId: string;
  trackingKey: string;
  scriptSrc: string;
  /** Inline the consent-free aggregate beacon (sites.aggregate_measurement). */
  aggregate?: boolean;
  consentSetup?: ConsentSetup;
  /** URL of consent-banner.js; required for `cortiq-banner`. */
  bannerSrc?: string;
  /** Controller's legal name for the banner text; required for `cortiq-banner`. */
  company?: string;
  /** Privacy policy URL (https:// or a root-relative path); required for `cortiq-banner`. */
  policyUrl?: string;
  /** Banner data-policy-version; bump to ask visitors again. */
  policyVersion?: string;
  /** Banner sends Google Consent Mode v2 signals (data-consent-mode="google"). Opt-in. */
  googleConsentMode?: boolean;
  /** sites.banner_language. A fixed language adds data-lang; `auto` (default) leaves it to <html lang>. */
  bannerLanguage?: BannerLanguage;
  /** sites.tracking_mode. Cookieless (default) sets no cookies, keeps the session id in sessionStorage after consent and has no marketing features. */
  trackingMode?: 'cookieless' | 'full';
  /** Ask for marketing consent in the banner (click IDs, hashed email). Full mode only, ignored otherwise. */
  marketing?: boolean;
  /** SRI hash of scriptSrc (a pinned /v/<version>/ file). The browser refuses the tracker if it changed. */
  scriptIntegrity?: string;
  /** SRI hash of bannerSrc, as scriptIntegrity. */
  bannerIntegrity?: string;
}

/** Why the CortIQ banner snippet cannot be rendered yet, or null. No placeholder may reach a live site. */
export function bannerDetailsProblem({ company, policyUrl }: { company?: string; policyUrl?: string }): string | null {
  if (!company?.trim()) return 'Enter your legal company name: the banner names it as responsible for the data.';
  if (!policyUrl?.trim()) return 'Enter the URL of your privacy policy.';
  if (!/^(https:\/\/[^\s"'<>]+|\/(?!\/)[^\s"'<>]*)$/i.test(policyUrl.trim())) {
    return 'The privacy policy URL must start with https:// or / (a path on your site).';
  }
  return null;
}

function stripLineComments(source: string): string {
  return source
    .split('\n')
    .filter(line => !line.trimStart().startsWith('//'))
    .join('\n')
    .trim();
}

const SRI = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;

/** The integrity hash, validated: a malformed one would block the script on every page. */
function integrity(hash: string | undefined, what: string): string | null {
  if (hash === undefined) return null;
  if (!SRI.test(hash)) throw new Error(`Invalid SRI hash for ${what}`);
  return hash;
}

const escapeAttr = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// For values inside single-quoted JS strings in an inline <script>: no quote, backslash, line break or </script>.
const escapeJs = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/</g, '\\x3c').replace(/[\r\n\u2028\u2029]/g, '');

export function renderTrackingSnippet(
  {
    apiUrl, siteId, trackingKey, scriptSrc, aggregate = false, consentSetup = 'own-cmp',
    bannerSrc, company, policyUrl, policyVersion, googleConsentMode = false, bannerLanguage = 'auto',
    trackingMode = 'cookieless', marketing = false, scriptIntegrity, bannerIntegrity,
  }: TrackingSnippetOptions,
  sources: { loader: string; beacon: string },
): string {
  const config = `    apiUrl: '${escapeJs(apiUrl)}',
    siteId: '${escapeJs(siteId)}',
    apiKey: '${escapeJs(trackingKey)}'`;
  const indent = (code: string) => code.split('\n').map(l => '  ' + l).join('\n');
  const beacon = indent(stripLineComments(sources.beacon));

  if (consentSetup === 'none') {
    return `<!-- CortIQ Analytics: aggregate measurement without a consent banner (no cookies, no device storage, no IDs). Requires Aggregate measurement: CortIQ dashboard → Settings → GDPR → Configuration → Tracking mode. -->
<script>
  window.cortiqConfig = {
${config},
    aggregate: true
  };
${beacon}
</script>`;
  }

  // crossOrigin is required with integrity on a cross-origin script; the pinned files send CORS headers.
  const scriptSri = integrity(scriptIntegrity, 'the tracker');
  const loaderSource = stripLineComments(sources.loader);
  if (!loaderSource.includes("s.src = '__CORTIQ_SRC__';")) throw new Error('Loader source placeholder not found');
  const loader = loaderSource.replace("s.src = '__CORTIQ_SRC__';", () => `s.src = '${escapeJs(scriptSrc)}';`
    + (scriptSri ? `
    s.integrity = '${scriptSri}';
    s.crossOrigin = 'anonymous';` : ''));
  const header = aggregate
    ? '<!-- CortIQ Analytics: counts page views without consent (no cookies, no device storage, no IDs); full tracking loads only after analytics consent -->'
    : '<!-- CortIQ Analytics: loads only after analytics consent -->';
  if (consentSetup === 'cortiq-banner') {
    const problem = bannerDetailsProblem({ company, policyUrl });
    if (problem) throw new Error(problem);
  }
  // Cookieless switches off every marketing feature, so the banner must not ask for it.
  const full = trackingMode === 'full';
  const categories = full && marketing ? 'analytics,marketing' : 'analytics';
  const bannerSri = integrity(bannerIntegrity, 'the banner');
  // Only known codes reach the attribute; anything else falls back to <html lang>.
  const lang = bannerLanguage !== 'auto' && (BANNER_LANGUAGES as readonly string[]).includes(bannerLanguage) ? bannerLanguage : null;
  // The banner tag comes first so the loader can read its data-policy-version.
  const banner = consentSetup === 'cortiq-banner'
    ? `<!-- CortIQ consent banner. List only the purposes you use in data-categories (analytics, marketing,
     preferences) and bump data-policy-version when the policy or the categories change.${googleConsentMode ? `
     It sends Google Consent Mode v2 signals: move this tag into <head> above your Google tags (gtag.js,
     GTM) and drop defer, so they wait for the choice.` : ''} -->
<script src="${escapeAttr(bannerSrc ?? 'https://cortiq.se/consent-banner.js')}"
  data-site-id="${escapeAttr(siteId)}"
  data-api-url="${escapeAttr(apiUrl)}"
  data-company="${escapeAttr(company!.trim())}"
  data-policy-url="${escapeAttr(policyUrl!.trim())}"
  data-categories="${categories}"
  data-policy-version="${escapeAttr(policyVersion?.trim() || '1')}"${aggregate ? '\n  data-aggregate="true"' : ''}${lang ? `\n  data-lang="${lang}"` : ''}${googleConsentMode ? '\n  data-consent-mode="google"' : ''}${bannerSri ? `
  integrity="${bannerSri}" crossorigin="anonymous"` : ''}
  defer></script>
`
    : '';
  return `${banner}${header}
<script>
  window.cortiqConfig = {
${config}${full ? '' : ',\n    cookieless: true'}${aggregate ? ',\n    aggregate: true' : ''}
  };
${aggregate ? beacon + '\n' : ''}${indent(loader)}
</script>`;
}
