// Canonical list of tracking vendors Tracking Check recognises. Same principle as
// ai-bot-registry.ts: one list, imported wherever vendors are classified.
import type { ConsentCategory } from './tracking-check/types.ts';
import { cookiePatterns } from './cookie-registry.ts';
import type { Market, Purpose } from './jurisdiction/types.ts';

export type CspDirective = 'script-src' | 'connect-src' | 'img-src' | 'frame-src';
export interface VendorMatcher { host: RegExp; path?: RegExp; query?: RegExp }
export interface Vendor {
  id: string;
  name: string;
  category: ConsentCategory;
  /** Google advertising/analytics tag (GTM, GA4, Google Ads). */
  googleTag: boolean;
  requests: VendorMatcher[];
  cookies: RegExp[];
  idFrom?: (url: URL) => string | null;
  csp: Partial<Record<CspDirective, string[]>>;
  impact: string;
  /** 'cmp': consent management platform; 'infrastructure': neither a tag nor tracking (fonts, captcha). Default 'tag'. */
  kind?: 'tag' | 'cmp' | 'infrastructure';
  /** Extra guidance shown with consent findings: what the tool does and where it is switched off. */
  note?: string;
  /** Functional tool whose consent need depends on how it is configured: reported as "verify" when it loads before consent, never pass/fail. */
  verify?: string;
  /**
   * Subresource Integrity: false when the vendor serves its script from a fixed URL and updates it in place (tag
   * managers, pixels, CMP loaders), so a fixed hash in an integrity attribute would break it. A RegExp: only scripts
   * whose host matches cannot carry a fixed hash. Absent: a versioned copy with integrity is possible.
   */
  sriPossible?: false | RegExp;
  /** Spec §6.4 privacy facts; absent = all unknown (see vendorPrivacy). */
  privacy?: VendorPrivacy;
  /** Vendor-specific sentence for the script integrity findings. */
  sriNote?: string;
  /** Identifies people or companies behind a visit (B2B reveal tools). Shown as a legal finding in the GTM audit. */
  identifiesVisitors?: boolean;
}

const param = (name: string, prefix: string) => (u: URL): string | null => {
  const v = u.searchParams.get(name);
  return v && v.startsWith(prefix) ? v : null;
};
const ANY = /./;

/** Shared "verify" note for third-party content embeds (social posts, video, audio, maps). */
function embedNote(what: string, company: string): string {
  return `An embedded ${what} loads from ${company} when the page loads, before anyone interacts with it, so the visitor's IP address reaches ${company} and cookies may be set. A plain link or a click-to-load preview loads nothing until the visitor asks.`;
}

export interface PrivacySource { title: string; ref: string; checked: string }
/** Spec 2026-12-12 §2.2: does the recipient use the data for its own purposes (or can it link visits across sites)? */
export type RecipientRole = 'own_purposes' | 'processor';
export interface SourcedRole { value: RecipientRole; source: PrivacySource }
/**
 * Spec 2026-12-12 §4.2: query parameter names in which the vendor's requests carry the page address, title or
 * referrer. basis 'tag_script': the names are keys in the vendor's own tag script, not documented by the vendor.
 */
export interface SourcedPageParams { names: readonly string[]; basis: 'vendor_docs' | 'tag_script'; source: PrivacySource }
export interface VendorTransfer { dpf: boolean | null; scc: boolean | null; other: string | null; source: PrivacySource }
/** Site setup an IP processing entry depends on; null = applies whenever the vendor's tag runs. */
export type IpCondition = 'google_ads_link';
/** Purposes the vendor documents for IP addresses it receives (spec §5.5: method ip_address without storage). */
export interface IpProcessing {
  purposes: readonly Purpose[]; from: string; markets: readonly Market[] | null; source: PrivacySource; termsRef: string | null;
  condition: IpCondition | null;
}
/** Spec §6.4. Every field is null (or empty) until verified at a source; null = unknown, shown as unknown. */
export interface VendorPrivacy {
  /** Contracting entity per region, where it differs ({ eea: '…', us: '…' }). */
  legalEntity: Record<string, string> | null;
  processingCountries: string[] | null; storageCountries: string[] | null; remoteAccessCountries: string[] | null;
  transfer: VendorTransfer | null; retention: string | null; privacyUrl: string | null;
  /** Ids into the vendor-terms pack (jurisdiction/vendor-terms.ts). */
  termsRefs: readonly string[]; ipProcessing: readonly IpProcessing[];
  /** null = unknown; read as own_purposes by the risk assessment (uncertainty never lowers a level). */
  recipientRole: SourcedRole | null;
  /** null = cannot determine whether the page address is sent, never "not sent". */
  pageParams: SourcedPageParams | null;
}
export const UNKNOWN_PRIVACY: VendorPrivacy = {
  legalEntity: null, processingCountries: null, storageCountries: null, remoteAccessCountries: null,
  transfer: null, retention: null, privacyUrl: null, termsRefs: [], ipProcessing: [],
  recipientRole: null, pageParams: null,
};
const CHECKED_RISK = '2026-12-12';
const GTAG_SCRIPT: PrivacySource = { title: 'Google tag script (gtag.js): dl and dt keys', ref: 'https://www.googletagmanager.com/gtag/js', checked: CHECKED_RISK };

// Same source and start date as vendor-terms' google.ip_based_ads (a test keeps them equal).
const GOOGLE_IP: IpProcessing = {
  purposes: ['ad_measurement', 'ad_personalization'], from: '2026-08-03', markets: ['eu', 'uk', 'ch'], termsRef: 'google.ip_based_ads', condition: null,
  source: { title: 'Google Analytics Help: Updates to Google Analytics Data Controls (IP addresses flow to linked Google Ads)', ref: 'https://support.google.com/analytics/answer/17016975', checked: '2026-12-03' },
};
// Legal entity and transfer basis were not confirmed at a Google source on 2026-12-03: left null.
const GOOGLE_PRIVACY = { ...UNKNOWN_PRIVACY, privacyUrl: 'https://policies.google.com/privacy', ipProcessing: [GOOGLE_IP] };
// GA4 passes IP addresses on only to a linked Google Ads account (same source).
const GA4_IP: IpProcessing = { ...GOOGLE_IP, condition: 'google_ads_link' };

export const TRACKING_VENDORS: Vendor[] = [
  {
    id: 'gtm', name: 'Google Tag Manager', category: 'necessary', googleTag: true, sriPossible: false,
    // /a: the Google tag's diagnostics beacon (seen 2026-11-12 on example-site.com).
    requests: [{ host: /^www\.googletagmanager\.com$/, path: /^\/gtm\.js/ }, { host: /^www\.googletagmanager\.com$/, path: /^\/a$/ }],
    cookies: [], idFrom: param('id', 'GTM-'),
    csp: { 'script-src': ['*.googletagmanager.com'], 'img-src': ['*.googletagmanager.com'], 'connect-src': ['*.googletagmanager.com'] },
    impact: 'Tags managed in GTM (for example GA4, Google Ads and Meta) do not run.',
  },
  {
    // Adobe's tag manager (Launch): like GTM it loads other tags and sends nothing itself.
    id: 'adobe-tags', name: 'Adobe Tags (Launch)', category: 'necessary', googleTag: false, sriPossible: false,
    requests: [{ host: /^assets\.adobedtm\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['assets.adobedtm.com'] },
    impact: 'Tags managed in Adobe Tags (for example Adobe Analytics and Target) do not run.',
  },
  {
    id: 'ga4', name: 'Google Analytics 4', category: 'analytics', googleTag: true, sriPossible: false,
    privacy: { ...GOOGLE_PRIVACY, termsRefs: ['google.ip_based_ads'], ipProcessing: [GA4_IP],
      pageParams: { names: ['dl', 'dt'], basis: 'tag_script', source: GTAG_SCRIPT } },
    requests: [
      { host: /^www\.googletagmanager\.com$/, path: /^\/gtag\/js/, query: /[?&]id=(G|GT)-/ },
      { host: /^((region\d+|www)\.)?google-analytics\.com$|^(region\d+\.)?analytics\.google\.com$/, path: /^\/(g|j)\/collect/ },
      // Google signals: the GA4 tag copies hits here when signals are on.
      { host: /^stats\.g\.doubleclick\.net$/, path: /^\/(g|j)\/collect/ },
      // Server-side tagging on the site's own domain (e.g. analytics.example.com): the tagging server forwards to GA4.
      { host: ANY, path: /^\/g\/collect$/, query: /[?&]tid=G-/ },
    ],
    // FPID, FPLC, FPGSID: first-party cookies set by a server-side tagging server.
    cookies: cookiePatterns('ga4'),
    idFrom: (u) => param('id', 'G-')(u) ?? param('tid', 'G-')(u),
    csp: { 'script-src': ['*.googletagmanager.com'], 'img-src': ['*.google-analytics.com', '*.googletagmanager.com'], 'connect-src': ['*.google-analytics.com', '*.analytics.google.com', '*.googletagmanager.com'] },
    impact: 'Google Analytics records no visits or conversions from these pages.',
  },
  {
    // One entry for both embed modes: thumbnails (ytimg) and video (googlevideo) are shared by them.
    // Before Google Ads: the player itself calls googleads.g.doubleclick.net/pagead/id and static.doubleclick.net/instream
    // (ad status), plus www.google.com/js/th and jnn-pa.googleapis.com (bot check). Verified 2026-11-09 against www.example.org.
    id: 'youtube', name: 'YouTube embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [
      { host: /(^|\.)youtube(-nocookie)?\.com$/ }, { host: /(^|\.)ytimg\.com$/ }, { host: /(^|\.)googlevideo\.com$/ },
      { host: /^googleads\.g\.doubleclick\.net$/, path: /^\/pagead\/id$/ }, { host: /^static\.doubleclick\.net$/, path: /^\/instream\// },
      { host: /^www\.google\.com$/, path: /^\/js\/th\// }, { host: /^jnn-pa\.googleapis\.com$/ },
    ],
    cookies: cookiePatterns('youtube'),
    csp: { 'frame-src': ['www.youtube.com', 'www.youtube-nocookie.com'] },
    impact: 'Embedded YouTube videos do not play.',
    verify: 'An embedded YouTube video loads from Google when the page loads, before anyone presses play. The standard embed (youtube.com) can set YouTube cookies at that point; in privacy-enhanced mode (youtube-nocookie.com) Google says it stores no information about the visit until the video is played, but the player and thumbnail still load from Google. A click-to-load preview loads nothing until the visitor asks.',
  },
  {
    id: 'google-ads', name: 'Google Ads', category: 'marketing', googleTag: true, sriPossible: false,
    privacy: { ...GOOGLE_PRIVACY, termsRefs: ['google.eucp.personalization', 'google.eucp.measurement', 'google.consent_signals', 'google.ip_based_ads', 'google.ec_terms'] },
    requests: [
      { host: /^www\.googletagmanager\.com$/, path: /^\/gtag\/js/, query: /[?&]id=AW-/ },
      { host: /^(googleads\.g\.doubleclick\.net|www\.googleadservices\.com|ad\.doubleclick\.net)$/ },
      // Country domains (google.nl, google.se) follow the visitor's location; /ads/ga-audiences is GA4 remarketing.
      { host: /^www\.google\.([a-z]{2,3}|com?\.[a-z]{2})$/, path: /^\/(pagead|ccm|rmkt|ads)\// },
      { host: /^(pagead2|ade)\.googlesyndication\.com$|^adservice\.google\.com$/ },
    ],
    cookies: cookiePatterns('google-ads'),
    idFrom: (u) => {
      const id = param('id', 'AW-')(u);
      if (id) return id;
      const m = u.pathname.match(/\/(?:pagead\/(?:1p-)?conversion|pagead\/viewthroughconversion)\/(\d+)/);
      return m ? `AW-${m[1]}` : null;
    },
    csp: { 'script-src': ['*.googletagmanager.com', 'www.googleadservices.com', 'googleads.g.doubleclick.net'], 'img-src': ['www.google.com', 'googleads.g.doubleclick.net', 'www.googleadservices.com'], 'connect-src': ['www.google.com', 'googleads.g.doubleclick.net', 'www.googleadservices.com'], 'frame-src': ['td.doubleclick.net', 'bid.g.doubleclick.net'] },
    impact: 'Google Ads cannot attribute conversions to ad clicks, so Smart Bidding optimises on incomplete data.',
  },
  {
    id: 'hubspot', name: 'HubSpot tracking code', category: 'analytics', googleTag: false, sriPossible: false,
    // js.hubspot.com and cta-service-*: CTAs (web interactives) loaded by the tracking code. Verified 2026-11-09 against a live customer site.
    requests: [
      { host: /^(js(-eu1)?\.hs-(scripts|analytics|banner)\.(com|net)|(js|forms)\.hscollectedforms\.net|track(-eu1)?\.hubspot\.com|js(-eu1)?\.usemessages\.com)$/ },
      { host: /^(js(-eu1)?|cta-service-[a-z0-9-]+)\.hubspot\.com$/ }, { host: /^api(-eu1)?\.hubapi\.com$/, path: /^\/hs-script-loader-public\// },
    ],
    cookies: cookiePatterns('hubspot'),
    idFrom: (u) => (/^js(-eu1)?\.hs-scripts\.com$/.test(u.hostname) ? u.pathname.match(/^\/(\d+)\.js/)?.[1] ?? null : null),
    csp: { 'script-src': ['js.hs-scripts.com', 'js.hs-analytics.net', 'js.hs-banner.com', 'js.hscollectedforms.net', 'js.usemessages.com'], 'connect-src': ['*.hubspot.com', 'forms.hscollectedforms.net'], 'img-src': ['track.hubspot.com'] },
    impact: 'HubSpot cannot link form submissions to page views or traffic source (Original Source falls back to Direct or Offline), and cannot capture gclid for Google Ads offline conversions.',
  },
  {
    // Loaded by the HubSpot tracking code when HubSpot Ads is connected.
    id: 'hubspot-ads', name: 'HubSpot ads pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^js\.hsadspixel\.net$/ }],
    cookies: [],
    csp: { 'script-src': ['js.hsadspixel.net'] },
    impact: 'HubSpot Ads cannot attribute contacts to ads or build ad audiences.',
  },
  {
    id: 'hubspot-forms', name: 'HubSpot forms', category: 'necessary', googleTag: false, sriPossible: false,
    // static.hsappstatic.net/ui-forms-*: the embed bundle of the current forms editor (seen 2026-11-12 on example-site.com).
    requests: [
      { host: /^(js(-eu1)?\.hsforms\.net|(forms|perf)(-[a-z]+\d+)?\.hsforms\.com|forms(-eu1)?\.hubspot\.com)$/ },
      { host: /^static\.hsappstatic\.net$/, path: /^\/ui-forms-/ },
    ],
    cookies: [],
    csp: { 'script-src': ['js.hsforms.net'], 'connect-src': ['forms.hsforms.com', 'forms.hubspot.com'], 'frame-src': ['forms.hsforms.com'], 'img-src': ['forms.hsforms.com'] },
    impact: 'HubSpot forms do not render or cannot be submitted.',
  },
  {
    // Forms hosted on Salesforce Marketing Cloud CloudPages. Verified 2026-11-09 against www.example.org/kontakt.
    id: 'salesforce-cloudpages', name: 'Salesforce Marketing Cloud forms (CloudPages)', category: 'necessary', googleTag: false,
    requests: [{ host: /(^|\.)mc-content\.com$/ }, { host: /(^|\.)fuelcdn\.com$/ }],
    cookies: [],
    csp: { 'frame-src': ['cloudpages.mc-content.com'], 'script-src': ['cloudpages.mc-content.com'], 'img-src': ['www.fuelcdn.com'] },
    impact: 'Forms hosted on Salesforce CloudPages do not render or cannot be submitted.',
  },
  {
    // Before Meta Pixel: the social SDK (sdk.js) and plugin iframes share connect.facebook.net / www.facebook.com with it.
    id: 'facebook-embed', name: 'Facebook embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /^connect\.facebook\.net$/, path: /\/sdk(\.js|\/)/ }, { host: /^(www|web)\.facebook\.com$/, path: /^\/(v[\d.]+\/)?plugins\// }],
    cookies: [],
    csp: { 'script-src': ['connect.facebook.net'], 'frame-src': ['www.facebook.com'] },
    impact: 'Embedded Facebook posts, videos or page boxes do not appear.',
    verify: embedNote('Facebook post, video or page box', 'Meta'),
  },
  {
    id: 'meta', name: 'Meta Pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^connect\.facebook\.net$/ }, { host: /^www\.facebook\.com$/, path: /^\/tr/ }],
    cookies: cookiePatterns('meta'),
    idFrom: (u) => (u.hostname === 'www.facebook.com' ? u.searchParams.get('id') : null),
    csp: { 'script-src': ['connect.facebook.net'], 'connect-src': ['www.facebook.com', 'connect.facebook.net'], 'img-src': ['www.facebook.com'], 'frame-src': ['www.facebook.com'] },
    impact: 'Meta Ads cannot attribute conversions to ads.',
    privacy: {
      ...UNKNOWN_PRIVACY,
      recipientRole: { value: 'own_purposes', source: { title: 'Meta Business Tools Terms: event data used for ad delivery and personalisation', ref: 'https://www.facebook.com/legal/businesstech', checked: CHECKED_RISK } },
      pageParams: { names: ['dl', 'rl'], basis: 'tag_script', source: { title: 'Meta Pixel script (fbevents.js): dl and rl keys', ref: 'https://connect.facebook.net/en_US/fbevents.js', checked: CHECKED_RISK } },
    },
  },
  {
    id: 'linkedin', name: 'LinkedIn Insight Tag', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^(snap\.licdn\.com|px\.ads\.linkedin\.com|dc\.ads\.linkedin\.com)$/ }],
    cookies: cookiePatterns('linkedin'),
    idFrom: (u) => (u.hostname === 'px.ads.linkedin.com' ? u.searchParams.get('pid') : null),
    csp: { 'script-src': ['snap.licdn.com'], 'connect-src': ['px.ads.linkedin.com'], 'img-src': ['px.ads.linkedin.com'] },
    impact: 'LinkedIn Ads cannot attribute conversions or build retargeting audiences.',
  },
  {
    id: 'reddit', name: 'Reddit Pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^www\.redditstatic\.com$/, path: /^\/ads\// }, { host: /^(alb|pixel-config)\.reddit\.com$/ }],
    cookies: cookiePatterns('reddit'),
    idFrom: (u) => (u.hostname === 'alb.reddit.com' ? u.searchParams.get('id') : null),
    csp: { 'script-src': ['www.redditstatic.com'], 'connect-src': ['alb.reddit.com', 'pixel-config.reddit.com'], 'img-src': ['alb.reddit.com'] },
    impact: 'Reddit Ads cannot attribute conversions.',
  },
  {
    id: 'microsoft-ads', name: 'Microsoft Advertising (UET)', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^bat\.bing\.com$/ }],
    // MUID alone does not show UET: Clarity and Bing set it too.
    cookies: cookiePatterns('microsoft-ads'),
    idFrom: (u) => u.searchParams.get('ti'),
    csp: { 'script-src': ['bat.bing.com'], 'connect-src': ['bat.bing.com'], 'img-src': ['bat.bing.com'] },
    impact: 'Microsoft Advertising cannot attribute conversions.',
  },
  {
    id: 'clarity', name: 'Microsoft Clarity', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)clarity\.ms$/ }],
    // ANONCHK, SM, MR: Microsoft cookies the Clarity docs list. MUID is shared with Bing and UET, so it stays unattributed.
    cookies: cookiePatterns('clarity'),
    idFrom: (u) => u.pathname.match(/^\/tag\/(\w+)/)?.[1] ?? null,
    csp: { 'script-src': ['*.clarity.ms'], 'connect-src': ['*.clarity.ms'], 'img-src': ['*.clarity.ms'] },
    impact: 'Clarity records no sessions or heatmaps.',
    note: 'Clarity records sessions (clicks, scrolling, mouse movement). Microsoft asks for a consent signal for visitors in the EEA, the UK and Switzerland: load Clarity only after Statistics consent, or pass the choice through the Clarity consent API.',
  },
  {
    // Verified 2026-10-13 against a live Dynamicweb site: requests to cdn.extellio.com; cookies extellio_id.* and extellio_ses.*.
    id: 'extellio', name: 'Extellio', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)extellio\.com$/ }],
    cookies: cookiePatterns('extellio'),
    csp: { 'script-src': ['*.extellio.com'], 'connect-src': ['*.extellio.com'] },
    impact: 'Extellio records no visits.',
  },
  {
    id: 'cloudflare-insights', name: 'Cloudflare Web Analytics', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /^static\.cloudflareinsights\.com$/ }, { host: ANY, path: /^\/cdn-cgi\/rum/ }],
    cookies: [],
    csp: { 'script-src': ['static.cloudflareinsights.com'], 'connect-src': ['cloudflareinsights.com'] },
    impact: 'Cloudflare Web Analytics records no visits.',
  },
  {
    // Akamai's real-user monitoring (boomerang): measures each visitor's page loads, beacons to *.akstat.io.
    id: 'akamai-mpulse', name: 'Akamai mPulse', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)go-mpulse\.net$/ }, { host: /(^|\.)akstat\.io$/ }],
    cookies: cookiePatterns('akamai-mpulse'),
    csp: { 'script-src': ['*.go-mpulse.net'], 'connect-src': ['*.go-mpulse.net', '*.akstat.io'] },
    impact: 'Akamai mPulse records no page-load measurements.',
    note: 'mPulse measures page speed for real visitors and is usually injected by the Akamai CDN, not by GTM, so it is easy to miss. Switch it off in the Akamai property configuration if nobody uses the data, or make it wait for Statistics consent.',
  },
  // Adobe Experience Cloud. Verified 2026-11-09 against www.example.org.
  {
    id: 'adobe-analytics', name: 'Adobe Analytics', category: 'analytics', googleTag: false,
    requests: [{ host: /\.sc\.omtrdc\.net$/ }, { host: /(^|\.)2o7\.net$/ }],
    cookies: cookiePatterns('adobe-analytics'),
    csp: { 'script-src': ['assets.adobedtm.com'], 'connect-src': ['*.sc.omtrdc.net', '*.2o7.net'], 'img-src': ['*.sc.omtrdc.net', '*.2o7.net'] },
    impact: 'Adobe Analytics records no visits or conversions from these pages.',
  },
  {
    id: 'adobe-edge', name: 'Adobe Experience Platform Web SDK', category: 'analytics', googleTag: false,
    requests: [{ host: /(^|\.)data\.adobedc\.net$/ }, { host: /^edge\.adobedc\.net$/ }],
    cookies: cookiePatterns('adobe-edge'),
    csp: { 'connect-src': ['*.data.adobedc.net', 'edge.adobedc.net'] },
    impact: 'Adobe Experience Platform receives no events, so Analytics, Target and audiences fed by the Web SDK get no data.',
  },
  {
    // The visitor ID shared by Adobe products. The ID service fetches it from dpm.demdex.net/id; other demdex calls are Audience Manager.
    id: 'adobe-ecid', name: 'Adobe Experience Cloud ID', category: 'analytics', googleTag: false,
    requests: [{ host: /^dpm\.demdex\.net$/, path: /^\/id$/ }],
    cookies: cookiePatterns('adobe-ecid'),
    csp: { 'connect-src': ['*.demdex.net'] },
    impact: 'Adobe tools cannot recognise returning visitors across Adobe products.',
  },
  {
    id: 'adobe-target', name: 'Adobe Target', category: 'marketing', googleTag: false,
    requests: [{ host: /\.tt\.omtrdc\.net$/ }],
    cookies: cookiePatterns('adobe-target'),
    csp: { 'connect-src': ['*.tt.omtrdc.net'] },
    impact: 'Adobe Target shows no personalised content or A/B test variants.',
    note: 'Adobe Target personalises content and runs A/B tests per visitor. It usually loads through Adobe Tags (Launch): make the Target rule wait for consent there.',
  },
  {
    id: 'adobe-audience-manager', name: 'Adobe Audience Manager', category: 'marketing', googleTag: false,
    requests: [{ host: /(^|\.)demdex\.net$/ }, { host: /(^|\.)everesttech\.net$/ }],
    cookies: cookiePatterns('adobe-audience-manager'),
    csp: { 'connect-src': ['*.demdex.net'], 'img-src': ['*.demdex.net', '*.everesttech.net'], 'frame-src': ['*.demdex.net'] },
    impact: 'Adobe Audience Manager cannot build or sync advertising audiences.',
  },
  {
    id: 'contentsquare', name: 'Contentsquare', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)contentsquare\.(net|com)$/ }],
    cookies: cookiePatterns('contentsquare'),
    csp: { 'script-src': ['t.contentsquare.net'], 'connect-src': ['*.contentsquare.net'] },
    impact: 'Contentsquare records no sessions or heatmaps.',
  },
  {
    id: 'hotjar', name: 'Hotjar', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)hotjar\.(com|io)$/ }],
    cookies: cookiePatterns('hotjar'),
    csp: { 'script-src': ['*.hotjar.com'], 'connect-src': ['*.hotjar.com', '*.hotjar.io', 'wss://*.hotjar.com'], 'img-src': ['*.hotjar.com'] },
    impact: 'Hotjar records no sessions, heatmaps or surveys.',
  },
  {
    // Optimizely Web Experimentation: the project snippet (cdn.optimizely.com/js/<project id>.js) is rebuilt on every publish.
    id: 'optimizely', name: 'Optimizely Web Experimentation', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)optimizely\.com$/ }],
    cookies: cookiePatterns('optimizely'),
    idFrom: (u) => (u.hostname === 'cdn.optimizely.com' ? u.pathname.match(/^\/js\/(\d+)\.js/)?.[1] ?? null : null),
    csp: { 'script-src': ['cdn.optimizely.com'], 'connect-src': ['logx.optimizely.com', '*.optimizely.com'] },
    impact: 'Optimizely runs no experiments or personalisation, so visitors see the original page.',
    sriNote: 'The Optimizely snippet is rebuilt every time an experiment is published, so it cannot carry a fixed hash.',
  },
  {
    // Matomo Cloud (<name>.matomo.cloud, script on cdn.matomo.cloud) and On-Premise (any host, matomo.php/piwik.php).
    id: 'matomo', name: 'Matomo', category: 'analytics', googleTag: false, sriPossible: /(^|\.)matomo\.cloud$/,
    requests: [
      { host: /(^|\.)matomo\.cloud$/ },
      { host: ANY, path: /\/(matomo|piwik)\.(js|php)$/ },
      // Matomo Tag Manager container on an On-Premise install.
      { host: ANY, path: /\/js\/container_[A-Za-z0-9]+\.js$/ },
    ],
    cookies: cookiePatterns('matomo'),
    idFrom: (u) => (/\/(matomo|piwik)\.php$/.test(u.pathname) ? u.searchParams.get('idsite') : null),
    csp: { 'script-src': ['cdn.matomo.cloud'], 'connect-src': ['*.matomo.cloud'], 'img-src': ['*.matomo.cloud'] },
    impact: 'Matomo records no visits or goals from these pages.',
    note: 'Matomo can run with cookies or with cookies disabled. Without cookies it still receives the IP address and browser data, so whether it may load before consent depends on how it is configured and on the market. On-Premise installs need their own host in the CSP.',
  },
  {
    id: 'cortiq', name: 'CortIQ', category: 'analytics', googleTag: false,
    requests: [
      { host: /\.supabase\.co$/, path: /^\/functions\/v1\/(track-event|track-navigation|visitor-identification|link-click-counter|track-web-vitals|ai-bot-tracker|record-conversion|pixel-tracking)/ },
      { host: ANY, path: /\/(cortiq|spa-tracking)(\.min)?\.js$/ },
    ],
    cookies: cookiePatterns('cortiq'),
    csp: { 'connect-src': ['*.supabase.co'] },
    impact: 'CortIQ records no visits.',
    sriNote: 'CortIQ\'s install snippet has a pinned option that loads a versioned copy with integrity and crossorigin already set.',
    privacy: {
      ...UNKNOWN_PRIVACY,
      recipientRole: { value: 'processor', source: { title: 'CortIQ Terms of Service and Data Processing Agreement', ref: 'https://cortiq.se/terms/', checked: CHECKED_RISK } },
    },
  },
  // B2B visitor identification. Verified 2026-11-06 against a production site's GTM container.
  {
    id: 'leadfeeder', name: 'Leadfeeder (Dealfront)', category: 'marketing', googleTag: false, sriPossible: false, identifiesVisitors: true,
    requests: [{ host: /(^|\.)lfeeder\.com$/ }],
    cookies: cookiePatterns('leadfeeder'),
    csp: { 'script-src': ['sc.lfeeder.com'], 'connect-src': ['*.lfeeder.com'] },
    impact: 'Leadfeeder cannot identify visiting companies.',
  },
  {
    id: 'zoominfo', name: 'ZoomInfo WebSights', category: 'marketing', googleTag: false, sriPossible: false, identifiesVisitors: true,
    // Clickagy is ZoomInfo's intent data service; zi-tag.js loads it (seen 2026-11-12 on example-site.com).
    requests: [{ host: /(^|\.)zi-scripts\.com$|(^|\.)zoominfo\.com$|(^|\.)clickagy\.com$/ }],
    cookies: cookiePatterns('zoominfo'),
    csp: { 'script-src': ['js.zi-scripts.com', 'ws-assets.zoominfo.com', 'tags.clickagy.com'], 'connect-src': ['*.zoominfo.com', '*.zi-scripts.com', '*.clickagy.com'] },
    impact: 'ZoomInfo cannot identify visiting companies.',
  },
  {
    id: 'claydar', name: 'Claydar', category: 'marketing', googleTag: false, sriPossible: false, identifiesVisitors: true,
    requests: [{ host: /(^|\.)claydar\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['static.claydar.com'], 'connect-src': ['*.claydar.com'] },
    impact: 'Claydar cannot identify visiting companies.',
  },
  {
    id: 'inzynk', name: 'Inzynk', category: 'marketing', googleTag: false, sriPossible: false, identifiesVisitors: true,
    requests: [{ host: /(^|\.)inzynk\.io$/ }],
    cookies: cookiePatterns('inzynk'),
    csp: { 'script-src': ['tags.inzynk.io'], 'connect-src': ['*.inzynk.io'] },
    impact: 'Inzynk cannot identify visiting companies.',
  },
  // Verified 2026-11-17 from vendor install docs. RB2B loads from a CloudFront distribution or its S3 bucket.
  {
    id: 'rb2b', name: 'RB2B', category: 'marketing', googleTag: false, sriPossible: false, identifiesVisitors: true,
    requests: [
      { host: /^ddwl4m2hdecbv\.cloudfront\.net$/, path: /^\/b\// },
      { host: /^s3-us-west-2\.amazonaws\.com$/, path: /^\/b2bjsstore\// },
      { host: /^b2bjsstore\.s3\.us-west-2\.amazonaws\.com$/ },
    ],
    cookies: [],
    csp: { 'script-src': ['ddwl4m2hdecbv.cloudfront.net', 's3-us-west-2.amazonaws.com', 'b2bjsstore.s3.us-west-2.amazonaws.com'], 'connect-src': ['*.rb2b.com'] },
    impact: 'RB2B cannot identify visiting people.',
  },
  {
    id: 'apollo', name: 'Apollo.io website tracker', category: 'marketing', googleTag: false, sriPossible: false, identifiesVisitors: true,
    requests: [{ host: /^assets\.apollo\.io$/, path: /^\/micro\/website-tracker/ }],
    cookies: [],
    csp: { 'script-src': ['assets.apollo.io'], 'connect-src': ['*.apollo.io'] },
    impact: 'Apollo cannot identify visiting companies.',
  },
  // Ad pixels. Hosts must not overlap the embed entries (www.tiktok.com, assets|widgets.pinterest.com).
  {
    id: 'tiktok-pixel', name: 'TikTok Pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^analytics\.tiktok\.com$/ }],
    cookies: cookiePatterns('tiktok-pixel'),
    csp: { 'script-src': ['analytics.tiktok.com'], 'connect-src': ['analytics.tiktok.com'] },
    impact: 'TikTok Ads receives no page views or conversions.',
  },
  {
    id: 'pinterest-pixel', name: 'Pinterest Tag', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^s\.pinimg\.com$/, path: /^\/ct\// }, { host: /^ct\.pinterest\.com$/ }],
    cookies: cookiePatterns('pinterest-pixel'),
    csp: { 'script-src': ['s.pinimg.com'], 'connect-src': ['ct.pinterest.com'], 'img-src': ['ct.pinterest.com'] },
    impact: 'Pinterest Ads receives no page views or conversions.',
  },
  {
    id: 'snap-pixel', name: 'Snap Pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^sc-static\.net$/ }, { host: /^tr\.snapchat\.com$/ }],
    cookies: cookiePatterns('snap-pixel'),
    csp: { 'script-src': ['sc-static.net'], 'connect-src': ['tr.snapchat.com'], 'img-src': ['tr.snapchat.com'] },
    impact: 'Snapchat Ads receives no page views or conversions.',
  },
  {
    id: 'x-pixel', name: 'X (Twitter) Pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^static\.ads-twitter\.com$/ }, { host: /^analytics\.twitter\.com$/ }],
    cookies: cookiePatterns('x-pixel'),
    csp: { 'script-src': ['static.ads-twitter.com'], 'connect-src': ['analytics.twitter.com'], 'img-src': ['analytics.twitter.com', 't.co'] },
    impact: 'X Ads receives no page views or conversions.',
  },
  {
    id: 'criteo', name: 'Criteo OneTag', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)criteo\.(com|net)$/ }],
    cookies: cookiePatterns('criteo'),
    csp: { 'script-src': ['dynamic.criteo.com', 'static.criteo.net'], 'connect-src': ['*.criteo.com'], 'img-src': ['*.criteo.com'] },
    impact: 'Criteo receives no product views or sales for retargeting.',
  },
  {
    id: 'g2', name: 'G2 / Capterra tracking', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^(tr|ct)\.capterra\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['ct.capterra.com'], 'connect-src': ['tr.capterra.com'], 'img-src': ['tr.capterra.com'] },
    impact: 'G2 and Capterra cannot attribute visits or conversions from their listings.',
  },
  {
    id: 'openai-ads', name: 'OpenAI Ads pixel', category: 'marketing', googleTag: false, sriPossible: false,
    requests: [{ host: /^bzrcdn\.openai\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['bzrcdn.openai.com'], 'connect-src': ['*.openai.com'] },
    impact: 'OpenAI Ads receives no conversions.',
  },
  {
    id: 'vwo', name: 'VWO', category: 'analytics', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)visualwebsiteoptimizer\.com$|(^|\.)wingify\.net$/ }],
    cookies: cookiePatterns('vwo'),
    csp: { 'script-src': ['dev.visualwebsiteoptimizer.com'], 'connect-src': ['*.visualwebsiteoptimizer.com', '*.wingify.net'] },
    impact: 'VWO runs no experiments, so visitors see the original page.',
  },
  // Functional widgets: whether they need consent depends on what they store and send.
  {
    id: 'chilipiper', name: 'Chili Piper', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)chilipiper\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['js.chilipiper.com'], 'connect-src': ['*.chilipiper.com'], 'frame-src': ['*.chilipiper.com'] },
    impact: 'Meeting booking after form submission does not work.',
    verify: 'A meeting scheduler is functional when a visitor books, but loaded on every page it can also track visitors and set cookies before anyone uses it.',
  },
  {
    id: '1mind', name: '1mind', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)1mind\.com$/ }],
    cookies: cookiePatterns('1mind'),
    csp: { 'script-src': ['launcher.1mind.com'], 'connect-src': ['*.1mind.com'], 'frame-src': ['*.1mind.com'] },
    impact: 'The 1mind AI assistant does not appear.',
    verify: 'An AI sales assistant is functional when a visitor talks to it, but it processes what visitors type and may identify or track them before anyone uses it.',
  },
  {
    id: 'marker-io', name: 'Marker.io feedback widget', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)marker\.io$/ }],
    cookies: [],
    csp: { 'script-src': ['edge.marker.io'], 'connect-src': ['*.marker.io'], 'frame-src': ['*.marker.io'] },
    impact: 'The feedback and bug report button does not appear.',
    verify: 'A feedback widget is functional when someone reports a problem, but loaded for every visitor it contacts Marker.io on each page view, and some setups record the session or console. It is usually meant for the site\'s own team and can be limited to them.',
  },
  {
    id: 'ip-lookup', name: 'IP address lookup (ipify and similar)', category: 'preferences', googleTag: false,
    requests: [{ host: /(^|\.)(ipify\.org|ipapi\.co|ipinfo\.io|ip-api\.com|ipwho\.is|ipgeolocation\.io|ipdata\.co|ipregistry\.co|db-ip\.com|geolocation-db\.com|freeipapi\.com)$/ }],
    cookies: [],
    csp: { 'connect-src': ['api.ipify.org', 'api64.ipify.org', 'ipapi.co', 'ipinfo.io', 'ip-api.com', 'ipwho.is'] },
    impact: 'Scripts that look up the visitor\'s IP address or location get no answer.',
    verify: 'An IP lookup service returns the visitor\'s IP address, often with location, to a script on the page. It stores nothing itself, but the address is usually looked up to identify the visitor\'s company or to pass it on to another tool. Find the script that calls it (DevTools → Network → the request → Initiator).',
  },
  {
    id: 'libsyn', name: 'Libsyn podcast player', category: 'preferences', googleTag: false,
    requests: [{ host: /(^|\.)libsyn\.com$/ }, { host: /(^|\.)libsynpro\.com$/ }],
    cookies: [],
    csp: { 'frame-src': ['html5-player.libsyn.com'] },
    impact: 'Embedded podcast episodes do not play.',
    verify: 'An embedded podcast player is content the visitor asked for, but it loads from Libsyn on every page view and may count listeners or set cookies before anyone presses play.',
  },
  {
    // The player keeps a visitor record in localStorage under "wistia" (loads, plays, email) and reports views to Wistia.
    id: 'wistia', name: 'Wistia video', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)wistia\.(com|net|io)$/ }],
    cookies: cookiePatterns('wistia'),
    csp: { 'script-src': ['fast.wistia.com', 'fast.wistia.net'], 'frame-src': ['fast.wistia.net'], 'connect-src': ['*.wistia.com', '*.wistia.net'] },
    impact: 'Embedded Wistia videos do not play.',
    verify: `${embedNote('Wistia video', 'Wistia')} The Wistia player keeps a visitor record in local storage and reports viewing statistics to Wistia; Wistia documents privacy mode and Wistia.consent(false), which stop visitor tracking until consent.`,
  },
  {
    id: 'x-embed', name: 'X (Twitter) embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /^(platform|syndication)\.(twitter|x)\.com$/ }, { host: /^cdn\.syndication\.twimg\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['platform.twitter.com'], 'frame-src': ['platform.twitter.com', 'syndication.twitter.com'] },
    impact: 'Embedded posts and timelines from X do not appear.',
    verify: embedNote('X post or timeline', 'X'),
  },
  {
    id: 'instagram-embed', name: 'Instagram embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)instagram\.com$/ }, { host: /(^|\.)cdninstagram\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['www.instagram.com'], 'frame-src': ['www.instagram.com'] },
    impact: 'Embedded Instagram posts do not appear.',
    verify: embedNote('Instagram post', 'Meta'),
  },
  {
    // The LinkedIn Insight Tag (snap.licdn.com, px.ads.linkedin.com) is a separate vendor above.
    id: 'linkedin-embed', name: 'LinkedIn embed', category: 'preferences', googleTag: false,
    requests: [{ host: /^www\.linkedin\.com$/, path: /^\/embed\// }],
    cookies: [],
    csp: { 'frame-src': ['www.linkedin.com'] },
    impact: 'Embedded LinkedIn posts do not appear.',
    verify: embedNote('LinkedIn post', 'LinkedIn'),
  },
  {
    id: 'tiktok-embed', name: 'TikTok embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /^www\.tiktok\.com$/, path: /^\/(embed|player)/ }],
    cookies: [],
    csp: { 'script-src': ['www.tiktok.com'], 'frame-src': ['www.tiktok.com'] },
    impact: 'Embedded TikTok videos do not appear.',
    verify: embedNote('TikTok video', 'TikTok'),
  },
  {
    id: 'pinterest-embed', name: 'Pinterest widget', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /^(assets|widgets)\.pinterest\.com$/ }],
    cookies: [],
    csp: { 'script-src': ['assets.pinterest.com'], 'connect-src': ['widgets.pinterest.com'] },
    impact: 'Pinterest Save buttons and embedded pins do not appear.',
    verify: embedNote('Pinterest button or pin', 'Pinterest'),
  },
  {
    id: 'vimeo', name: 'Vimeo embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /^player\.vimeo\.com$/ }, { host: /(^|\.)vimeocdn\.com$/ }],
    cookies: cookiePatterns('vimeo'),
    csp: { 'frame-src': ['player.vimeo.com'] },
    impact: 'Embedded Vimeo videos do not play.',
    verify: `${embedNote('Vimeo video', 'Vimeo')} Vimeo documents a dnt=1 player parameter that stops the player tracking session data, including cookies.`,
  },
  {
    // Webflow's video element wraps YouTube and Vimeo in a cdn.embedly.com frame (seen 2026-11-12 on example-group.com).
    id: 'embedly', name: 'Embedly video embed', category: 'preferences', googleTag: false,
    requests: [{ host: /^cdn\.embedly\.com$/ }], cookies: [],
    csp: { 'frame-src': ['cdn.embedly.com'] },
    impact: 'Embedded videos added with the site builder\'s video element do not play.',
    verify: embedNote('video frame', 'Embedly'),
  },
  {
    id: 'spotify-embed', name: 'Spotify embed', category: 'preferences', googleTag: false,
    requests: [{ host: /^open\.spotify\.com$/, path: /^\/embed/ }, { host: /(^|\.)spotifycdn\.com$/ }, { host: /^i\.scdn\.co$/ }],
    cookies: [],
    csp: { 'frame-src': ['open.spotify.com'] },
    impact: 'Embedded Spotify episodes and playlists do not play.',
    verify: embedNote('Spotify player', 'Spotify'),
  },
  {
    id: 'soundcloud-embed', name: 'SoundCloud embed', category: 'preferences', googleTag: false,
    requests: [{ host: /^w\.soundcloud\.com$/ }, { host: /(^|\.)sndcdn\.com$/ }],
    cookies: [],
    csp: { 'frame-src': ['w.soundcloud.com'] },
    impact: 'Embedded SoundCloud tracks do not play.',
    verify: embedNote('SoundCloud player', 'SoundCloud'),
  },
  {
    // Requests to www.google.com still count as "sent to Google" in strict-Google policy runs.
    id: 'google-maps', name: 'Google Maps embed', category: 'preferences', googleTag: false, sriPossible: false,
    requests: [{ host: /^(www|maps)\.google\.com$/, path: /^\/maps\// }, { host: /^maps\.(googleapis|gstatic)\.com$/ }],
    cookies: [],
    csp: { 'frame-src': ['www.google.com'], 'script-src': ['maps.googleapis.com'] },
    impact: 'Embedded maps do not appear.',
    verify: embedNote('Google map', 'Google'),
  },
  // Consent management platforms
  {
    id: 'cookieyes', kind: 'cmp', name: 'CookieYes', category: 'necessary', googleTag: false, sriPossible: false,
    requests: [{ host: /^(cdn-cookieyes\.com|log\.cookieyes\.com|directory\.cookieyes\.com)$/ }],
    cookies: cookiePatterns('cookieyes'),
    csp: { 'script-src': ['cdn-cookieyes.com'], 'connect-src': ['log.cookieyes.com', 'directory.cookieyes.com'] },
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  {
    id: 'cookiebot', kind: 'cmp', name: 'Cookiebot', category: 'necessary', googleTag: false, sriPossible: false,
    requests: [{ host: /^(consent|consentcdn|imgsct)\.cookiebot\.com$/ }],
    cookies: cookiePatterns('cookiebot'),
    csp: { 'script-src': ['consent.cookiebot.com', 'consentcdn.cookiebot.com'], 'connect-src': ['consentcdn.cookiebot.com'], 'img-src': ['imgsct.cookiebot.com'] },
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  {
    id: 'onetrust', kind: 'cmp', name: 'OneTrust', category: 'necessary', googleTag: false, sriPossible: false,
    requests: [{ host: /^(cdn\.cookielaw\.org|geolocation\.onetrust\.com|cdn-ukwest\.onetrust\.com)$/ }],
    cookies: cookiePatterns('onetrust'),
    csp: { 'script-src': ['cdn.cookielaw.org'], 'connect-src': ['geolocation.onetrust.com', 'cdn.cookielaw.org'] },
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  {
    id: 'complianz', kind: 'cmp', name: 'Complianz', category: 'necessary', googleTag: false,
    requests: [{ host: ANY, path: /\/wp-content\/plugins\/complianz/ }],
    cookies: cookiePatterns('complianz'),
    csp: {},
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  {
    // Verified 2026-10-13 against a live Dynamicweb site: choice cookie Dynamicweb.CookieOptInLevel, config
    // requests to /Admin/Public/CookieOptInLevelConfig.
    id: 'dynamicweb', kind: 'cmp', name: 'Dynamicweb cookie consent', category: 'necessary', googleTag: false,
    requests: [{ host: ANY, path: /\/Admin\/Public\/CookieOptInLevelConfig/ }],
    cookies: cookiePatterns('dynamicweb'),
    csp: {},
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  {
    id: 'usercentrics', kind: 'cmp', name: 'Usercentrics', category: 'necessary', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)usercentrics\.eu$/ }],
    cookies: cookiePatterns('usercentrics'),
    csp: { 'script-src': ['web.cmp.usercentrics.eu', 'app.usercentrics.eu'], 'connect-src': ['*.usercentrics.eu'] },
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  {
    id: 'cookie-information', kind: 'cmp', name: 'Cookie Information', category: 'necessary', googleTag: false, sriPossible: false,
    requests: [{ host: /(^|\.)cookieinformation\.com$/ }],
    cookies: cookiePatterns('cookie-information'),
    csp: { 'script-src': ['policy.app.cookieinformation.com'], 'connect-src': ['*.cookieinformation.com'] },
    impact: 'The cookie banner does not appear, so consent cannot be collected.',
  },
  // Infrastructure that is neither a tag nor an unknown third party
  {
    id: 'google-fonts', kind: 'infrastructure', name: 'Google Fonts', category: 'necessary', googleTag: false,
    requests: [{ host: /^fonts\.(googleapis|gstatic)\.com$/ }], cookies: [], csp: {},
    impact: 'Web fonts fall back to system fonts.',
  },
  {
    id: 'recaptcha', kind: 'infrastructure', name: 'Google reCAPTCHA', category: 'necessary', googleTag: false, sriPossible: false,
    // Also served from google.com without www (seen 2026-11-12 on example-site.com). rc::a–rc::f: the challenge's own
    // storage in its frame.
    requests: [{ host: /^(www\.)?(google|gstatic)\.com$/, path: /^\/recaptcha\// }], cookies: cookiePatterns('recaptcha'),
    // Google's documented reCAPTCHA CSP: the script loads from both hosts and the challenge runs in an iframe.
    csp: { 'script-src': ['www.google.com', 'www.gstatic.com'], 'frame-src': ['www.google.com', 'recaptcha.google.com'] },
    impact: 'Forms protected by reCAPTCHA cannot be submitted.',
  },
  {
    // Google's own frames (such as the reCAPTCHA challenge) report CSP violations of their own pages here.
    id: 'google-csp-reports', kind: 'infrastructure', name: 'Google CSP reports', category: 'necessary', googleTag: false,
    requests: [{ host: /^csp\.withgoogle\.com$/, path: /^\/csp\// }], cookies: [], csp: {},
    impact: 'Google does not receive reports about its own embedded frames. Nothing on the site changes.',
  },
  {
    // Webflow sites load their own scripts, styles and images from these hosts, plus jQuery from Webflow's CloudFront host.
    id: 'webflow', kind: 'infrastructure', name: 'Webflow (hosting)', category: 'necessary', googleTag: false,
    requests: [
      { host: /^(cdn\.prod|assets-global|assets|uploads-ssl)\.website-files\.com$/ },
      { host: /^uploads-ssl\.webflow\.com$/ },
      { host: /^d3e54v103j8qbb\.cloudfront\.net$/ },
    ],
    cookies: [], csp: {},
    impact: 'The site\'s own scripts, styles and images hosted by Webflow do not load.',
  },
  {
    // Cloudflare Web Analytics (cloudflareinsights.com) is an analytics vendor above, not infrastructure.
    id: 'cloudflare', kind: 'infrastructure', name: 'Cloudflare (CDN, Turnstile)', category: 'necessary', googleTag: false,
    // cdnjs files are versioned and can carry integrity; Turnstile's api.js changes in place.
    sriPossible: /(^|\.)challenges\.cloudflare\.com$/,
    // Turnstile challenges also run on subdomains such as brunhild.challenges.cloudflare.com.
    requests: [{ host: /^(cdnjs\.cloudflare\.com|([a-z0-9-]+\.)?challenges\.cloudflare\.com)$/ }], cookies: [], csp: {},
    impact: 'Scripts, styles or the Turnstile form check served from Cloudflare do not load.',
  },
  {
    id: 'akamai', kind: 'infrastructure', name: 'Akamai (CDN)', category: 'necessary', googleTag: false,
    requests: [{ host: /\.(akamaihd|akamaized|akamaiedge|edgekey|edgesuite)\.net$/ }], cookies: [], csp: {},
    impact: 'Files served from the Akamai CDN do not load.',
  },
  {
    id: 'public-cdn', kind: 'infrastructure', name: 'Public JavaScript CDN (jsDelivr, unpkg, Google Hosted Libraries)', category: 'necessary', googleTag: false,
    requests: [{ host: /^(cdn|fastly|gcore)\.jsdelivr\.net$/ }, { host: /^unpkg\.com$/ }, { host: /^ajax\.googleapis\.com$/ }], cookies: [], csp: {},
    impact: 'Libraries loaded from the public CDN do not load.',
  },
];

const byId = new Map(TRACKING_VENDORS.map((v) => [v.id, v]));
export const vendorById = (id: string): Vendor | undefined => byId.get(id);
/** Name of an infrastructure vendor (CDN, fonts, hosting, bot protection), else null. */
export const infrastructureVendorName = (id: string | null | undefined): string | null => {
  const v = id ? byId.get(id) : undefined;
  return v?.kind === 'infrastructure' ? v.name : null;
};

/** Privacy facts for a vendor: UNKNOWN_PRIVACY when none are recorded, null for an id that is not a vendor. */
export function vendorPrivacy(id: string): VendorPrivacy | null {
  const v = byId.get(id);
  return v ? v.privacy ?? UNKNOWN_PRIVACY : null;
}

/** Purposes the vendor documents for received IP addresses on that date (YYYY-MM-DD) in that market. A conditional
 *  entry counts only when the caller knows its condition holds (`met`); an unknown condition is left out here and is
 *  the caller's open question (read `condition` from vendorPrivacy). */
export function ipProcessingPurposes(vendorId: string, date: string, market: Market, met: readonly IpCondition[] = []): Purpose[] {
  const out = new Set<Purpose>();
  for (const ip of vendorPrivacy(vendorId)?.ipProcessing ?? []) {
    if (date < ip.from || (ip.markets && !ip.markets.includes(market))) continue;
    if (ip.condition && !met.includes(ip.condition)) continue;
    for (const p of ip.purposes) out.add(p);
  }
  return [...out];
}

export function vendorForUrl(raw: string): Vendor | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  for (const v of TRACKING_VENDORS) {
    if (v.requests.some((m) => m.host.test(u.hostname) && (!m.path || m.path.test(u.pathname)) && (!m.query || m.query.test(u.search)))) return v;
  }
  return null;
}

/**
 * Can a script at this URL carry a fixed integrity hash? False for a vendor that updates its file in place, and for
 * an unrecognised file on a host that only such vendors use (gtag/js with a Floodlight ID on googletagmanager.com).
 */
export function sriPossibleFor(raw: string): boolean {
  let host = '';
  try { host = new URL(raw).hostname; } catch { return true; }
  const possible = (v: Vendor) => (v.sriPossible === undefined ? true : v.sriPossible === false ? false : !v.sriPossible.test(host));
  const v = vendorForUrl(raw);
  if (v) return possible(v);
  // Matchers for any host (by path only) say nothing about this host.
  const onHost = TRACKING_VENDORS.filter((x) => x.requests.some((m) => m.host !== ANY && m.host.test(host)));
  return !onHost.length || onHost.some(possible);
}

const GOOGLE_HOST = /(^|\.)(google\.([a-z]{2,3}|com?\.[a-z]{2})|doubleclick\.net|googlesyndication\.com|googleadservices\.com|google-analytics\.com|googletagmanager\.com)$/;
/** True for a Google-owned advertising/analytics hostname, as opposed to a site's own server-side tagging domain. */
export const isGoogleDomain = (host: string): boolean => GOOGLE_HOST.test(host);
/** Exempt from "nothing is sent to Google": they carry no advertising or analytics data. */
export const GOOGLE_EXEMPT_VENDORS = ['google-fonts', 'recaptcha'];

/** True for requests to Google-owned advertising/analytics endpoints (google.<tld>, doubleclick, GTM, ...). Google Fonts and reCAPTCHA are exempt. */
export function isGoogleHost(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  const v = vendorForUrl(raw);
  if (v && GOOGLE_EXEMPT_VENDORS.includes(v.id)) return false;
  return GOOGLE_HOST.test(u.hostname) || !!v?.googleTag;
}

export function vendorForName(name: string): Vendor | null {
  return TRACKING_VENDORS.find((v) => v.cookies.some((re) => re.test(name))) ?? null;
}

export function extractVendorIds(urls: string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const raw of urls) {
    const v = vendorForUrl(raw);
    if (!v?.idFrom) continue;
    const id = v.idFrom(new URL(raw));
    if (!id) continue;
    if (!out.has(v.id)) out.set(v.id, new Set());
    out.get(v.id)!.add(id);
  }
  return out;
}
