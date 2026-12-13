// supabase/functions/_shared/privacy-intel/owner-copy.ts
// Spec 2026-12-12 §5: copy for the logged-in, site-owner-only risk section and the Sensitive pages setting.
// Draft until the jurist-agent review (plan Task 8) and lawyer questions L14/L15; shown only on admin-flagged test sites.
import type { Art9Category } from './sensitivity-terms.ts';

export const OWNER_RISK_HEADING = "CortIQ's technical risk assessment — pages that may be sensitive";
export const scopeLine = (n: number): string =>
  `${n} ${n === 1 ? 'page' : 'pages'} tested. Sensitive pages not tested are not included.`;
export const PREVIEW_NOTE = "Preview: this section is shown only on sites in CortIQ's test programme while its wording is under legal review.";
export const UNCONFIRMED_NOTE = 'CortIQ suggested that this page may concern special categories of data (art. 9) because a term in its address, title or heading matched CortIQ\'s list. Confirm or reject it under Setup → Sensitive pages. Until then the level is unconfirmed.';
export const ACCEPT_STATE_NOTE = 'Seen after the test browser accepted all categories. CortIQ does not lower this level after a banner choice: a banner choice may not be the explicit consent that art. 9(2)(a) asks for. This point is with a lawyer for review.';
export const EVENT_NOTE = "The event name matched a sensitive term in CortIQ's list. The name itself is not stored.";
export const UNDETERMINED_NOTE = 'CortIQ cannot determine whether the page address is sent to these recipients.';
export const DECISIONS_NOTE = 'Your decisions are applied to this report now. Pages you confirm after this run are assessed in full from the next run.';
export const PRESET_NOTE = 'An industry preset treats every page of the site as concerning that category. Path decisions below do not override it.';

export const ART9_LABEL: Record<Art9Category, string> = {
  racial_ethnic_origin: 'Racial or ethnic origin',
  political_opinions: 'Political opinions',
  religious_beliefs: 'Religious or philosophical beliefs',
  trade_union: 'Trade union membership',
  genetic_data: 'Genetic data',
  biometric_data: 'Biometric data',
  health: 'Health',
  sex_life_orientation: 'Sex life or sexual orientation',
};
