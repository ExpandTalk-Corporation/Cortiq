// supabase/functions/_shared/cookie-registry.ts
// Spec 2026-12-02 §6.2: the one cookie registry. It replaces tracking-vendors' per-vendor lists, its FALLBACK_COOKIES and
// cookie-scanner's COOKIE_DATABASE. Name patterns are for registry lookup only, never identity (§6.1: cookieKey).
// Order matters: the first matching entry wins, in the vendor order Tracking Check has always used.
// documented = the vendor's own published lifetime with source and checked date; null = none found. Never an observed
// value. Must not import tracking-vendors.ts (that file reads its cookie lists from here). Erasable TS only.
import type { ConsentCategory } from './tracking-check/types.ts';
import type { Purpose } from './jurisdiction/types.ts';
import type { Method } from './jurisdiction/methods.ts';

export const COOKIE_REGISTRY_VERSION = '2026.12.10-1';

export interface DocumentedLifetime { seconds: number | 'session'; source: string; checked: string }
export interface CookieEntry {
  pattern: RegExp; vendorId: string | null; category: ConsentCategory; purposes: readonly Purpose[]; method: Method;
  documented: DocumentedLifetime | null; renewedOnActivity: boolean | null; provider?: string; description?: string;
}

const DAY = 86_400;
const CHECKED = '2026-12-03';
const GA_COOKIES = 'https://support.google.com/analytics/answer/11397207';
const GOOGLE_ADS_COOKIES = 'https://business.safety.google/adscookies/';
const META_FBC = 'https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc/';
const MATOMO_COOKIES = 'https://matomo.org/faq/general/faq_146/';
const doc =(seconds: number, source: string): DocumentedLifetime => ({ seconds, source, checked: CHECKED });

const PURPOSES_BY_CATEGORY: Record<ConsentCategory, readonly Purpose[]> = {
  necessary: [], preferences: [], analytics: ['statistics'], marketing: ['ad_measurement', 'ad_personalization'],
};

type Extra = Partial<Pick<CookieEntry, 'documented' | 'renewedOnActivity' | 'provider' | 'description'>>;
type Pattern = RegExp | [RegExp, Extra];
const entry = (vendorId: string | null, category: ConsentCategory, p: Pattern): CookieEntry => {
  const [pattern, extra] = p instanceof RegExp ? [p, {}] : p;
  return { pattern, vendorId, category, purposes: PURPOSES_BY_CATEGORY[category], method: 'cookie_or_storage',
    documented: null, renewedOnActivity: null, ...extra };
};
const vendor = (vendorId: string, category: ConsentCategory, patterns: Pattern[]): CookieEntry[] =>
  patterns.map((p) => entry(vendorId, category, p));
const other = (pattern: RegExp, category: ConsentCategory, provider: string, description: string): CookieEntry =>
  entry(null, category, [pattern, { provider, description }]);

export const COOKIE_REGISTRY: readonly CookieEntry[] = [
  ...vendor('ga4', 'analytics', [
    // GA4 default 2 years, configurable "relative to most recent visit" (renewed) or "to first visit".
    [/^_ga$/, { documented: doc(730 * DAY, GA_COOKIES), renewedOnActivity: true, description: 'Distinguishes users' }],
    [/^_ga_/, { documented: doc(730 * DAY, GA_COOKIES), renewedOnActivity: true, description: 'Persists session state' }],
    [/^_gid$/, { documented: doc(DAY, GOOGLE_ADS_COOKIES), description: 'Distinguishes users' }],
    [/^_gat/, { description: 'Throttles request rate' }],
    [/^FPID$/, { documented: doc(730 * DAY, GOOGLE_ADS_COOKIES) }],
    [/^FPLC$/, { documented: doc(20 * 3600, GOOGLE_ADS_COOKIES) }],
    /^FPGSID$/,
  ]),
  ...vendor('youtube', 'preferences', [/^YSC$/, /^VISITOR_INFO1_LIVE$/, /^VISITOR_PRIVACY_METADATA$/, /^__Secure-YNID$/, /^__Secure-ROLLOUT_TOKEN$/]),
  ...vendor('google-ads', 'marketing', [
    [/^_gcl_(au|aw|dc)$/, { documented: doc(90 * DAY, GOOGLE_ADS_COOKIES), description: 'Stores ad click and conversion information' }],
    /^_gcl_/,
    // IDE: 13 months in the EEA/UK, 24 months elsewhere, so no single documented value.
    [/^IDE$/, { description: 'Ad targeting and measurement' }],
    [/^test_cookie$/, { documented: doc(15 * 60, GOOGLE_ADS_COOKIES) }],
  ]),
  ...vendor('hubspot', 'analytics', [/^__hstc$/, /^hubspotutk$/, /^__hssc$/, /^__hssrc$/]),
  ...vendor('meta', 'marketing', [
    [/^_fbp$/, { description: 'Identifies browsers for ad delivery and measurement' }],
    [/^_fbc$/, { documented: doc(90 * DAY, META_FBC), description: 'Stores the ad click id (fbclid)' }],
    [/^fr$/, { description: 'Ad delivery' }],
  ]),
  ...vendor('linkedin', 'marketing', [/^li_fat_id$/, /^li_sugr$/, /^li_gc$/, /^bcookie$/, /^lidc$/, /^UserMatchHistory$/, /^AnalyticsSyncHistory$/, /^ln_or$/]),
  ...vendor('reddit', 'marketing', [/^_rdt_uuid$/, /^_rdt_cid$/]),
  ...vendor('microsoft-ads', 'marketing', [/^_uetsid$/, /^_uetvid$/]),
  ...vendor('clarity', 'analytics', [/^_clck$/, /^_clsk$/, /^CLID$/, /^ANONCHK$/, /^SM$/, /^MR$/]),
  ...vendor('extellio', 'analytics', [/^_?extellio/i]),
  ...vendor('akamai-mpulse', 'analytics', [/^RT$/]),
  ...vendor('adobe-analytics', 'analytics', [/^s_(cc|sq|vi|fid|ecid|tp|ips|plt|lv|lv_s|vnum|invisit|nr\d*|ppvl?)$/, /^gpv(_|$)/]),
  ...vendor('adobe-edge', 'analytics', [/^kndctr_/]),
  ...vendor('adobe-ecid', 'analytics', [/^AMCVS?_/]),
  ...vendor('adobe-target', 'marketing', [/^mbox$/, /^at_check$/, /^mboxEdgeCluster$/]),
  ...vendor('adobe-audience-manager', 'marketing', [/^demdex$/, /^dpm$/, /^dextp$/, /^dst$/, /^aam_uuid$/]),
  ...vendor('contentsquare', 'analytics', [/^_cs_/]),
  ...vendor('hotjar', 'analytics', [/^_hj/]),
  ...vendor('optimizely', 'analytics', [/^optimizely/]),
  // Consent and opt-out records are necessary like the CMP cookies below; must stay before the matomo vendor entries.
  other(/^mtm_(cookie_)?consent(_removed)?$/, 'necessary', 'Matomo', 'Remembers the consent or opt-out choice'),
  other(/^matomo_sessid$/i, 'necessary', 'Matomo', 'CSRF nonce for the opt-out form'),
  // Names carry a site id and domain hash (_pk_id.1.1fff). Matomo Cloud and On-Premise set the same cookies.
  ...vendor('matomo', 'analytics', [
    [/^_pk_id[._]/, { documented: doc(395 * DAY, MATOMO_COOKIES), description: 'Stores a unique visitor ID' }],
    [/^_pk_ses[._]/, { documented: doc(30 * 60, MATOMO_COOKIES), description: 'Temporary data for the visit' }],
    [/^_pk_ref[._]/, { documented: doc(183 * DAY, MATOMO_COOKIES), description: 'Stores the referrer that brought the visitor' }],
    [/^_pk_cvar[._]/, { documented: doc(30 * 60, MATOMO_COOKIES), description: 'Custom variables for the visit' }],
    [/^_pk_hsr[._]/, { documented: doc(30 * 60, MATOMO_COOKIES), description: 'Heatmap session data' }],
    [/^_pk_uid[._]?/, { documented: doc(395 * DAY, MATOMO_COOKIES), description: 'Recognises users across domains' }],
    [/^_pk_testcookie/, { description: 'Checks cookie support' }],
  ]),
  // heatmap_consent stores the visitor's consent choice: necessary like the CMP cookies below, so not under the
  // analytics vendor 'cortiq'. Must stay before /^heatmap_/.
  other(/^heatmap_consent$/, 'necessary', 'CortIQ', 'Remembers the consent choice'),
  ...vendor('cortiq', 'analytics', [/^cortiq_/, [/^heatmap_/, { description: 'User behaviour and heatmap tracking' }]]),
  ...vendor('leadfeeder', 'marketing', [/^_lfa/]),
  ...vendor('zoominfo', 'marketing', [/^_zitok$/]),
  ...vendor('inzynk', 'marketing', [/^izcid$/, /^iztid$/]),
  ...vendor('tiktok-pixel', 'marketing', [/^_ttp$/]),
  ...vendor('pinterest-pixel', 'marketing', [/^_pin_unauth$/, /^_epik$/]),
  ...vendor('snap-pixel', 'marketing', [/^_scid/]),
  ...vendor('x-pixel', 'marketing', [/^personalization_id$/]),
  ...vendor('criteo', 'marketing', [/^cto_/]),
  ...vendor('vwo', 'analytics', [/^_vwo/, /^_vis_opt/]),
  ...vendor('1mind', 'preferences', [/^om_user_token$/]),
  ...vendor('wistia', 'preferences', [/^wistia$/]),
  ...vendor('vimeo', 'preferences', [/^vuid$/]),
  ...vendor('cookieyes', 'necessary', [/^cookieyes-consent$/]),
  ...vendor('cookiebot', 'necessary', [/^CookieConsent$/]),
  ...vendor('onetrust', 'necessary', [/^OptanonConsent$/, /^OptanonAlertBoxClosed$/]),
  ...vendor('complianz', 'necessary', [/^cmplz_/]),
  ...vendor('dynamicweb', 'necessary', [/^Dynamicweb\.CookieOptInLevel$/]),
  ...vendor('usercentrics', 'necessary', [/^uc_/]),
  ...vendor('cookie-information', 'necessary', [/^CookieInformationConsent$/]),
  ...vendor('recaptcha', 'necessary', [/^_GRECAPTCHA$/, /^rc::[a-f]/]),
  // Cookies with no vendor in tracking-vendors.ts (formerly FALLBACK_COOKIES / cookie-scanner's database).
  other(/^wordpress_/, 'necessary', 'WordPress', 'Core functionality and user sessions'),
  other(/^wp-settings-/, 'necessary', 'WordPress', 'User interface customisation'),
  other(/^PHPSESSID$/, 'necessary', 'PHP', 'Session management'),
  other(/^cookieconsent_status$/, 'preferences', 'Cookie Consent', 'Remembers the cookie choice'),
];

export const cookieEntry = (name: string): CookieEntry | null => COOKIE_REGISTRY.find((e) => e.pattern.test(name)) ?? null;
/** Registry category of a cookie name; null when unknown (never defaulted to 'necessary'). */
export const cookieCategory = (name: string): ConsentCategory | null => cookieEntry(name)?.category ?? null;
export const cookiePatterns = (vendorId: string): RegExp[] =>
  COOKIE_REGISTRY.filter((e) => e.vendorId === vendorId).map((e) => e.pattern);

/** §6.1 identity: cookie:<name>@<domain><path>[#partitioned:<top-level-site>]. Domain is lower-cased, name is not. */
export function cookieKey(c: { name: string; domain: string; path?: string; partitionedTopLevelSite?: string | null }): string {
  const base = `cookie:${c.name}@${c.domain.toLowerCase()}${c.path || '/'}`;
  return c.partitionedTopLevelSite ? `${base}#partitioned:${c.partitionedTopLevelSite}` : base;
}
