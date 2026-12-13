// supabase/functions/_shared/privacy-intel/risk.ts
// Spec 2026-12-12 §2: CortIQ's technical risk assessment of one observation, from two axes: the observation class
// (what was seen) and its context (page sensitivity, recipient role, identifier). Pure and table-driven. Uncertainty
// never lowers a level (unknown role = own_purposes) and the consent state never lowers a sensitive transfer: consent
// under art. 6 is not the explicit consent of art. 9(2)(a). The consent state is shown next to the level, never used
// to change it. Every assessment carries RISK_RULES_VERSION. Copy is a draft until the jurist-agent review (spec §8).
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
  1: 'Information point', 2: 'Needs investigation', 3: 'Needs purpose analysis', 4: 'High', 5: 'Very high',
};
export const levelText = (a: RiskAssessment): string =>
  (a.confirmed ? LEVEL_LABEL[a.level] : `${LEVEL_LABEL[a.level]} (unconfirmed — review)`);

export const CLASS_TEXT: Record<ObservationClass, string> = {
  preexisting_cookie: 'A cookie from another domain was already in the browser before this visit set anything. Listed for information.',
  unknown_identifier: 'A long-lived key whose value looks like an identifier was stored, and CortIQ does not recognise it. Check what it is used for.',
  request_before_consent: "The page contacted another company's server before the visitor agreed (no choice made yet, after refusing, or for a category the visitor did not accept). Check what the request is for and on what basis it is sent.",
  tracking_before_consent: 'A statistics or marketing tool was contacted before the visitor agreed (no choice made yet, after refusing, or for a category the visitor did not accept), with an identifier or at its measurement endpoint.',
  sensitive_transfer: 'The address or title of a page that may concern a special category of personal data was sent to another company. Together with other data, a visit to such a page can reveal something about the visitor.',
};

/** Short row titles for reports. */
export const CLASS_TITLE: Record<ObservationClass, string> = {
  preexisting_cookie: 'Cookie from another domain before the visit',
  unknown_identifier: 'Unknown long-lived identifier',
  request_before_consent: 'Request without consent',
  tracking_before_consent: 'Tracking without consent',
  sensitive_transfer: 'Page address sent from a possibly sensitive page',
};

/** Spec §5: the public Tracking Check shows these classes only; sensitivity and level 5 are for the site owner. */
export const PUBLIC_CLASSES: readonly ObservationClass[] = ['preexisting_cookie', 'unknown_identifier', 'request_before_consent', 'tracking_before_consent'];
