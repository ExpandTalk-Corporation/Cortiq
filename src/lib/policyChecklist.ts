// What a site's privacy policy must cover for a given install. The install guide shows
// these items and logs the owner's confirmation (policy_confirmations) before it shows
// the snippet. Bump the version whenever the wording changes, so owners confirm again.
// Covers what CortIQ does on the owner's behalf; not a full GDPR art. 13 template.
// Pure module: the foundation tests import it from disk.

import type { ConsentSetup } from './snippetTemplate';

export const POLICY_CHECKLIST_VERSION = '2026-12-05';

export type TrackingMode = 'cookieless' | 'full';

export interface PolicyChecklistOptions {
  trackingMode: TrackingMode;
  /** Ad click IDs, hashed email and lead quality to Google Ads. Full mode only. */
  marketing: boolean;
  /** sites.aggregate_measurement: consent-free daily totals (legitimate interest, art. 6(1)(f)). */
  aggregate?: boolean;
  /** Only the CortIQ banner shows the art. 21(4) objection line itself. */
  consentSetup?: ConsentSetup;
}

export function policyChecklist({ trackingMode, marketing, aggregate = false, consentSetup }: PolicyChecklistOptions): string[] {
  const items = [
    'Names your company as controller, with contact details (and your data protection officer, if you have one).',
    'Names CortIQ (Expandtalk Corporation AB) as your processor for website analytics.',
    'States the purpose, statistics on how the site is used, and the legal basis: the visitor\'s consent.',
    'Lists what is collected: pages viewed, referrer and campaign parameters, clicks and scroll depth (heatmaps), form conversions, and the IP address the browser sends with each request.',
  ];
  items.push(
    'A session identifier and its expiry time, stored in the browser\'s sessionStorage until the tab is closed and removed if consent is withdrawn.'
      + (trackingMode === 'cookieless' ? ' (If you set the tracker to memory only, state instead that the identifier is held in memory and not stored.)' : ''),
    'Bot checks after analytics consent: for visitors whose browser looks automated, device capability signals and a page counter stored in sessionStorage until the tab is closed.',
  );
  if (trackingMode === 'full') {
    items.push('Device details (browser, screen and window size, language, time zone, platform) used to recognise returning visitors across visits.');
  }
  if (trackingMode === 'full' && marketing) {
    items.push(
      'A separate purpose, measuring and optimising your Google Ads, based on the visitor\'s marketing consent.',
      'With marketing consent: ad click IDs from the landing URL (gclid, fbclid, msclkid, ttclid, li_fat_id).',
      'With marketing consent: a SHA-256 hash of the email entered in conversion forms, and the lead\'s quality from your CRM, sent by CortIQ on your behalf to Google Ads. The hash is still personal data. State Google\'s role and the safeguard for transfers outside the EU/EEA under your agreement with Google.',
    );
  }
  if (aggregate) {
    items.push(
      'Aggregate measurement as its own purpose: daily totals of page views, visits, visitors, sources and campaigns, time on the page and form or page goals, counted without consent. Legal basis: your legitimate interest (GDPR art. 6(1)(f)), and what that interest is.',
      'For aggregate measurement: the page address, referring site, campaign parameters, time in the foreground and form goals. Unique visitors are counted with a code derived from the IP address and browser, deleted daily. The counting stores nothing on the device.',
      consentSetup === 'own-cmp'
        ? 'The right to object to aggregate measurement: refusing statistics in your consent tool (CortIQ reads Cookiebot and Google Consent Mode) or a browser Global Privacy Control signal stops it from then on. Totals already counted stay.'
        : 'The right to object to aggregate measurement: turning off "Statistics" in the banner or a browser Global Privacy Control signal stops it from then on. Totals already counted stay.',
    );
    if (consentSetup === 'own-cmp') {
      items.push('Your own consent tool does not show CortIQ\'s objection line: tell visitors about the right to object to aggregate measurement clearly and separately from other information, at the latest on their first visit (GDPR art. 21(4)), for example in the first layer of your banner.');
    }
  }
  items.push(
    'Recipients: CortIQ and its sub-processors, and that some of them may access data from outside the EU/EEA, with the safeguards listed in CortIQ\'s privacy policy and DPA.',
    'States how long the data is kept.',
    'Explains how to withdraw consent at any time (the "Cookie settings" button or your own consent tool), without affecting earlier processing.',
    'Lists the visitor\'s rights (access, rectification, erasure, restriction, objection, portability) and the right to complain to a supervisory authority.',
  );
  return items;
}
