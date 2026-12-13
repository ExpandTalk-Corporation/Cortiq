// supabase/functions/_shared/privacy-intel/owner-copy.ts
// Spec 2026-12-12 §5: copy for the logged-in, site-owner-only risk section and the Sensitive pages setting.
// Draft until the jurist-agent review (plan Task 8) and lawyer questions L14/L15; shown only on admin-flagged test sites.
import type { Art9Category } from './sensitivity-terms.ts';

export const OWNER_RISK_HEADING = "CortIQ's technical risk assessment — pages that may be sensitive";
export const scopeLine = (n: number): string =>
  `${n} ${n === 1 ? 'page' : 'pages'} tested. Sensitive pages not tested are not included.`;
export const PREVIEW_NOTE = "Preview: this section is shown only on sites in CortIQ's test programme while its wording is under legal review.";
export const UNCONFIRMED_NOTE = "Unconfirmed. CortIQ's only basis is that a word in the page address, title, heading or an event name matched CortIQ's art. 9 term list. A word match does not show what the page or event is about. The level is shown as if the match were right. If the page is listed under Setup → Sensitive pages, confirm or reject it there.";
export const ACCEPT_STATE_NOTE = 'Seen after the test browser accepted all categories in the banner. CortIQ does not lower this level after acceptance: the test cannot tell whether that choice meets the requirements for explicit consent in GDPR art. 9(2)(a), or whether the site relies on another exception in art. 9(2).';
export const EVENT_NOTE = "An event name in this request contained a word from CortIQ's art. 9 term list. This section does not show the event name.";
export const UNDETERMINED_NOTE = 'CortIQ cannot determine whether the page address is sent to these recipients.';
export const DECISIONS_NOTE = 'Your decisions are applied to this report now. Pages you confirm after this run are assessed in full from the next run.';
export const PRESET_NOTE = 'An industry preset treats every page of the site as concerning that category. Path decisions below do not override it.';

export const ART9_LABEL: Record<Art9Category, string> = {
  racial_ethnic_origin: 'Racial or ethnic origin',
  political_opinions: 'Political opinions',
  religious_beliefs: 'Religious or philosophical beliefs',
  trade_union: 'Trade union membership',
  genetic_data: 'Genetic data',
  biometric_data: 'Biometric data for uniquely identifying a person',
  health: 'Data concerning health',
  sex_life_orientation: 'Data concerning sex life or sexual orientation',
};

/** Owner-only view (jurist suggestion 5): RISK_DISCLAIMER is written for a report anyone can run. */
export const OWNER_RISK_DISCLAIMER = "This is CortIQ's technical risk assessment of what an automated test browser observed on your site. It is not legal advice and does not say whether the site complies with the law. The test cannot see the site's legal basis or its agreements with vendors. Page sensitivity rests on word matching against CortIQ's term list and on your own decisions under Setup → Sensitive pages.";
