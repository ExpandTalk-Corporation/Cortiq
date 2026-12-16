// Heatmap screenshot variants. Clicks are only recorded after consent, so the heatmap is drawn on
// the page without its cookie banner ('clean'). The banner and logged-in variants are reference images.
//   clean     → stored at screenshot_urls[url][device]        (key unchanged, so old rows still load)
//   banner    → stored at screenshot_urls[url][`${device}:banner`]
//   logged_in → stored at screenshot_urls[url][`${device}:logged_in`], upload only: CortIQ never
//               stores a visitor's or the owner's login session to take it automatically.

export const SCREENSHOT_VARIANTS = ['clean', 'banner', 'logged_in'] as const;
export type ScreenshotVariant = typeof SCREENSHOT_VARIANTS[number];

/** Variants the take-screenshot function can capture; logged_in is upload only. */
export const CAPTURABLE_VARIANTS: readonly ScreenshotVariant[] = ['clean', 'banner'];

export function isScreenshotVariant(v: unknown): v is ScreenshotVariant {
  return typeof v === 'string' && (SCREENSHOT_VARIANTS as readonly string[]).includes(v);
}

export function screenshotKey(device: string, variant: ScreenshotVariant): string {
  return variant === 'clean' ? device : `${device}:${variant}`;
}

// The CortIQ banner plus the most common consent platforms. Hidden with CSS only: no clicks, so
// the page is captured as a visitor sees it before choosing, minus the banner layer.
export const CONSENT_BANNER_SELECTORS = [
  '#crtq-consent-banner',
  '#crtq-consent-settings',
  '#CybotCookiebotDialog', '#CybotCookiebotDialogBodyUnderlay',          // Cookiebot
  '#onetrust-consent-sdk',                                              // OneTrust
  '.cky-consent-container', '.cky-overlay', '.cky-btn-revisit-wrapper', // CookieYes
  '#cookie-law-info-bar', '.cli-modal-backdrop',                        // CookieYes legacy
  '#cmplz-cookiebanner-container', '.cmplz-cookiebanner',               // Complianz
  '#usercentrics-root', '#usercentrics-cmp-ui',                         // Usercentrics
  '#didomi-host', '.didomi-popup-backdrop',                             // Didomi
  '#iubenda-cs-banner',                                                 // iubenda
  '#moove_gdpr_cookie_info_bar',                                        // GDPR Cookie Compliance
  '#cookie-notice',                                                     // Cookie Notice
  '.borlabs-cookie', '#BorlabsCookieBox',                               // Borlabs
  '.cc-window', '.cc-revoke',                                           // Osano / cookieconsent
  '#cm', '#s-cnt',                                                      // orestbida cookieconsent v2
  '#cc-main',                                                           // orestbida cookieconsent v3
  '.qc-cmp2-container',                                                 // Quantcast / InMobi
  '#truste-consent-track',                                              // TrustArc
] as const;

/** CSS that hides consent banners. */
export function hideConsentBannerCss(): string {
  return `${CONSENT_BANNER_SELECTORS.join(',\n')} { display: none !important; visibility: hidden !important; }`;
}

/** Extra Browserless /screenshot fields for a variant. */
export function screenshotRequestExtras(variant: ScreenshotVariant): Record<string, unknown> {
  return variant === 'clean' ? { addStyleTag: [{ content: hideConsentBannerCss() }] } : {};
}
