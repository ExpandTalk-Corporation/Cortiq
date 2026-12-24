// supabase/functions/_shared/privacy-intel/risk.ts
// Spec 2026-12-12 §2: CortIQ's technical risk assessment of one observation, from two axes: the observation class
// (what was seen) and its context (page sensitivity, recipient role, identifier). Pure and table-driven. Uncertainty
// never lowers a level (unknown role = own_purposes) and the consent state never lowers a sensitive transfer: a banner
// choice is not automatically the explicit consent of art. 9(2)(a), and the test cannot tell. The consent state is shown next to the level, never used
// to change it. Every assessment carries RISK_RULES_VERSION. Copy: jurist-agent reviewed 2026-12-13 (reviewed_agent,
// not lawyer approval — spec §8); CR-L16 (LEK vs GDPR art. 6, foreign-market reputational risk) is still open for a lawyer.
// Erasable TS only.
import type { ConsentState } from '../tracking-check/types.ts';
import type { RecipientRole } from '../tracking-vendors.ts';
import type { SensitivityLevel } from './sensitivity-terms.ts';

export const RISK_RULES_VERSION = '2026.12.12-2';
export const OBSERVATION_CLASSES = [
  'preexisting_cookie', 'unknown_identifier', 'request_before_consent', 'tracking_before_consent', 'sensitive_transfer',
] as const;
export type ObservationClass = typeof OBSERVATION_CLASSES[number];
export type RiskLevel = 1 | 2 | 3 | 4 | 5;

export interface RiskInput {
  cls: ObservationClass; sensitivity: SensitivityLevel; role: RecipientRole | null; hasIdentifier: boolean;
  consentState: ConsentState;
}
export interface RiskAssessment { level: RiskLevel; confirmed: boolean; ruleId: string; version: string }

const BASE: Record<Exclude<ObservationClass, 'sensitive_transfer'>, RiskLevel> = {
  preexisting_cookie: 1, unknown_identifier: 2, request_before_consent: 3, tracking_before_consent: 4,
};

export function assessRisk(input: RiskInput): RiskAssessment {
  const { cls } = input;
  if (cls !== 'sensitive_transfer') return { level: BASE[cls], confirmed: true, ruleId: `risk.${cls}`, version: RISK_RULES_VERSION };
  if (input.sensitivity === 'none') throw new RangeError('sensitive_transfer needs a suggested or confirmed page');
  const role = input.role ?? 'own_purposes';
  const [level, rule]: [RiskLevel, string] = role === 'own_purposes' ? [5, 'own_purposes']
    : input.hasIdentifier ? [4, 'processor_identifier'] : [3, 'processor_no_identifier'];
  return { level, confirmed: input.sensitivity === 'confirmed', ruleId: `risk.sensitive_transfer.${rule}`, version: RISK_RULES_VERSION };
}

export const RISK_HEADING = "CortIQ's technical risk assessment";
export const LEVEL_LABEL: Record<RiskLevel, string> = {
  1: 'Information point', 2: 'Needs investigation', 3: 'Needs purpose analysis', 4: 'High – check first', 5: 'Very high – check first',
};
export const levelText = (a: RiskAssessment): string =>
  (a.confirmed ? LEVEL_LABEL[a.level] : `${LEVEL_LABEL[a.level]} (unconfirmed — review)`);

// Jurist-agent review 2026-12-13 (reviewed_agent): titles and texts describe what the test browser observed, never
// a conclusion about the site's lawfulness. See jurist-review.md in the phase 2 sdd folder.
export const CLASS_TEXT: Record<ObservationClass, string> = {
  preexisting_cookie: 'A cookie from another domain was already in the test browser before this page visit set anything. This page visit did not set it. Listed for information.',
  unknown_identifier: "A long-lived value that looks like an identifier was stored, and its name is not in CortIQ's registry. An unknown name is not a problem in itself. Check what it is used for.",
  request_before_consent: 'In this test, the page contacted a server on another domain while the test browser had given no consent for it: no choice made yet, after "Reject all", or for a tool CortIQ classes in a category the test did not accept. Some such requests may be exempt from the consent requirement, for example when they are strictly necessary for a service the visitor asked for. The test cannot see what the request is used for or the site\'s legal basis. Check both.',
  tracking_before_consent: 'In this test, a tool CortIQ classes as statistics or marketing was contacted while the test browser had given no consent for that category: no choice made yet, after "Reject all", or a category the test did not accept. The request carried an identifier or went to the tool\'s measurement endpoint. It can be a cookieless ping that the site sends by design. The site\'s banner may place the tool in another category. Whether consent is needed depends on what is stored on or read from the device and on the site\'s legal basis, which the test cannot see.',
  sensitive_transfer: 'The address or title of a page that may concern a special category of personal data was sent to another company. Together with other data, a visit to such a page can reveal something about the visitor.',
};

/** Short row titles for reports. */
export const CLASS_TITLE: Record<ObservationClass, string> = {
  preexisting_cookie: 'Cookie from another domain before the visit',
  unknown_identifier: 'Unknown long-lived identifier',
  request_before_consent: 'Third-party request with no matching consent in the test',
  tracking_before_consent: 'Measurement request with no matching consent in the test',
  sensitive_transfer: 'Page address sent from a possibly sensitive page',
};

/** Spec §5 footer, own constant so the boundary test's `DISCLAIMER` search still matches RiskSectionView.tsx via
 * this name; the generic `DISCLAIMER` (jurisdiction) is unrelated and unchanged. Rendered after "Rules version {v}." */
export const RISK_DISCLAIMER = "This is CortIQ's technical risk assessment of what an automated test browser observed. It is not legal advice and does not say whether the site complies with the law. The test cannot see the site's legal basis, its agreements with vendors or how its own banner categorises each tool. Anyone can run this check on any site; the site owner may not have reviewed this report.";

/** Row note for a request_before_consent row whose vendor the registry lists as infrastructure. Says what the
 * registry says and what to check, never that consent is or is not needed. */
export const infrastructureNote = (vendorName: string): string =>
  `CortIQ's vendor registry lists ${vendorName} as infrastructure (content delivery, fonts, hosting or bot protection). Such services can be strictly necessary for the site to work; that depends on how the vendor uses the data. Document the purpose.`;

/** Spec §5: the public Tracking Check shows these classes only; sensitivity and level 5 are for the site owner. */
export const PUBLIC_CLASSES: readonly ObservationClass[] = ['preexisting_cookie', 'unknown_identifier', 'request_before_consent', 'tracking_before_consent'];
