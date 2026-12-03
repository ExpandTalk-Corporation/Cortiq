// supabase/functions/_shared/jurisdiction/information-requirements.ts
// Spec 2026-12-02 §7.6: which information a privacy notice must contain, per market. Prepared for the policy
// comparison (§5.4, third level) only; nothing generates policy text from it. Same status ladder and sources /
// uncertainties as the law pack; below approved_internal every element is shown as a draft requirement list.
// Lawyer question L11 covers the catalogue. CortIQ's technical defaults, not legal advice.
import { MARKETS, PRODUCTION_STATUSES, RULE_STATUSES } from './types.ts';
import type { Answer, Market, RuleSource, RuleStatus } from './types.ts';

export const INFO_REQUIREMENTS_VERSION = '2026.12.03-1';
export type Condition = 'has_dpo' | 'legitimate_interest' | 'third_country_transfer' | 'consent_basis' | 'automated_decisions';
export interface InfoRequirement {
  id: string; markets: readonly Market[]; law: string | null; document: 'privacy' | 'cookie'; element: string;
  appliesWhen: 'collected_from_subject' | 'not_from_subject'; condition: Condition | null;
  concepts: readonly string[]; // term ids in policy-terms.ts (PR 2); 'ns.*' = any term in the namespace
  sources: readonly RuleSource[]; status: RuleStatus; uncertainties: readonly string[];
}

const GDPR: RuleSource = { title: 'Regulation (EU) 2016/679 (GDPR) art. 13 and 14', ref: 'CELEX:32016R0679', checked: '2026-12-03' };
const UK_GDPR: RuleSource = { title: 'UK GDPR art. 13 and 14', ref: 'https://www.legislation.gov.uk/eur/2016/679/contents', checked: '2026-12-03' };
const RIGHTS = ['right.access', 'right.rectification', 'right.erasure', 'right.restriction', 'right.objection', 'right.portability'];

// [art. 13 ref, art. 14 ref, element, concepts, condition]
type Row = [string | null, string | null, string, string[], Condition | null];
const ROWS: Row[] = [
  ['13.1.a', '14.1.a', 'controller_identity', ['controller.identity', 'controller.contact'], null],
  ['13.1.b', '14.1.b', 'dpo_contact', ['dpo.contact'], 'has_dpo'],
  ['13.1.c', '14.1.c', 'purposes_and_legal_basis', ['purpose.*', 'legal_basis.*'], null],
  [null, '14.1.d', 'data_categories', ['data_category.*'], null],
  ['13.1.d', '14.2.b', 'legitimate_interests', ['legitimate_interest.*'], 'legitimate_interest'],
  ['13.1.e', '14.1.e', 'recipients', ['recipient.*'], null],
  ['13.1.f', '14.1.f', 'third_country_transfers', ['transfer.*'], 'third_country_transfer'],
  ['13.2.a', '14.2.a', 'retention', ['retention.*'], null],
  ['13.2.b', '14.2.c', 'data_subject_rights', RIGHTS, null],
  ['13.2.c', '14.2.d', 'withdraw_consent', ['right.withdraw_consent'], 'consent_basis'],
  ['13.2.d', '14.2.e', 'complaint', ['right.complaint'], null],
  ['13.2.e', null, 'provision_requirement', ['provision.requirement'], null],
  [null, '14.2.f', 'source', ['source.*'], null],
  ['13.2.f', '14.2.g', 'automated_decisions', ['automated_decision.*'], 'automated_decisions'],
];
// UK only: Data (Use and Access) Act 2025 added art. 13(2)(ca) / 14(2)(da), in force 2026-06-19 (legislation.gov.uk, checked 2026-12-03).
const UK_ROWS: Row[] = [['13.2.ca', '14.2.da', 'complaint_to_controller', ['right.complaint_controller'], null]];

function gdprFamily(prefix: string, market: Market, source: RuleSource, uncertainty: string, rows: readonly Row[] = ROWS): InfoRequirement[] {
  const out: InfoRequirement[] = [];
  for (const [a13, a14, element, concepts, condition] of rows) {
    for (const [art, appliesWhen] of [[a13, 'collected_from_subject'], [a14, 'not_from_subject']] as const) {
      if (!art) continue;
      out.push({ id: `${prefix}.${art}`, markets: [market], law: null, document: 'privacy', element, appliesWhen, condition,
        concepts, sources: [source], status: 'draft', uncertainties: [uncertainty] });
    }
  }
  return out;
}

const DRAFTS: InfoRequirement[] = [
  { id: 'ch.fadp.19.2', markets: ['ch'], law: null, document: 'privacy', element: 'notice_at_collection', appliesWhen: 'collected_from_subject',
    condition: null, concepts: ['controller.identity', 'controller.contact', 'purpose.*', 'recipient.*'],
    sources: [{ title: 'Federal Act on Data Protection (revFADP, SR 235.1) art. 19(2)', ref: 'https://www.fedlex.admin.ch/eli/cc/2022/491/en', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text; exceptions in art. 20 revFADP not modelled.'] },
  { id: 'ch.fadp.19.3', markets: ['ch'], law: null, document: 'privacy', element: 'data_categories', appliesWhen: 'not_from_subject',
    condition: null, concepts: ['data_category.*'],
    sources: [{ title: 'Federal Act on Data Protection (revFADP, SR 235.1) art. 19(3)', ref: 'https://www.fedlex.admin.ch/eli/cc/2022/491/en', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text.'] },
  { id: 'ch.fadp.19.4', markets: ['ch'], law: null, document: 'privacy', element: 'third_country_transfers', appliesWhen: 'collected_from_subject',
    condition: 'third_country_transfer', concepts: ['transfer.*'],
    sources: [{ title: 'Federal Act on Data Protection (revFADP, SR 235.1) art. 19(4)', ref: 'https://www.fedlex.admin.ch/eli/cc/2022/491/en', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text.'] },
  { id: 'us_ca.ccpa.1798_100.a', markets: ['us_ca'], law: 'us_ccpa', document: 'privacy', element: 'notice_at_collection',
    appliesWhen: 'collected_from_subject', condition: null,
    concepts: ['data_category.*', 'purpose.*', 'sale_or_share.*', 'retention.*'],
    sources: [{ title: 'Cal. Civ. Code §1798.100(a) (CCPA notice at collection)', ref: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.100', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['CCPA regulations (11 CCR §7012) add format and content details not modelled here.', 'Applies only when the business meets the CCPA thresholds (profile question us_ccpa).', 'Statute text not reachable on 2026-12-03 (leginfo returned 403); elements taken from the plan, verify before review.'] },
  { id: 'ca_qc.p39_1.s8', markets: ['ca_qc'], law: null, document: 'privacy', element: 'notice_at_collection', appliesWhen: 'collected_from_subject',
    condition: null, concepts: ['purpose.*', 'collection_means.*', 'right.access', 'right.rectification', 'right.withdraw_consent', 'recipient.*', 'transfer.*'],
    sources: [{ title: 'Act respecting the protection of personal information in the private sector (CQLR c P-39.1) s. 8 (Law 25)', ref: 'https://www.legisquebec.gouv.qc.ca/en/document/cs/P-39.1', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text; s. 8.1 (technology that identifies, locates or profiles) not modelled.', 'Statute text not reachable on 2026-12-03 (LegisQuébec and CanLII returned 403); elements taken from the plan, verify before review.'] },
  { id: 'br.lgpd.9', markets: ['br'], law: null, document: 'privacy', element: 'notice_at_collection', appliesWhen: 'collected_from_subject',
    condition: null, concepts: ['purpose.*', 'retention.*', 'controller.identity', 'controller.contact', 'recipient.*', 'right.*'],
    sources: [{ title: 'Lei nº 13.709/2018 (LGPD) art. 9', ref: 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text; ANPD guidance not reviewed.', 'Art. 9 II (form of processing) and VI (responsibilities of the processing agents) have no concept yet.'] },
];

export const INFORMATION_REQUIREMENTS: readonly InfoRequirement[] = [
  ...gdprFamily('eu.gdpr', 'eu', GDPR, 'Conditions ("where applicable") are modelled as facts; art. 13(4) and 14(5) exceptions are not modelled.'),
  ...gdprFamily('uk.ukgdpr', 'uk', UK_GDPR, 'Conditions ("where applicable") are modelled as facts; art. 13(4) and 14(5) exceptions are not modelled. DUAA 2025 also amended 14(1)(f), 14(2)(e) and 14(2)(g) and added 13(5)-(7) (research exemption); the modelled elements are unchanged.',
    [...ROWS, ...UK_ROWS]),
  ...DRAFTS,
];

const CONCEPT = /^[a-z_]+\.(?:[a-z0-9_]+|\*)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function validateCatalogue(entries: readonly InfoRequirement[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id)) errors.push(`${e.id}: duplicate id`);
    seen.add(e.id);
    if (!e.markets.length || !e.markets.every((m) => (MARKETS as readonly string[]).includes(m))) errors.push(`${e.id}: invalid market`);
    if (!(RULE_STATUSES as readonly string[]).includes(e.status)) errors.push(`${e.id}: invalid status`);
    if (!e.concepts.length || !e.concepts.every((c) => CONCEPT.test(c))) errors.push(`${e.id}: invalid concept`);
    if (!e.sources.length || !e.sources.every((s) => s.title && s.ref && DAY.test(s.checked))) errors.push(`${e.id}: missing source`);
    if (!e.uncertainties.length) errors.push(`${e.id}: missing uncertainties`);
  }
  return errors;
}

export interface SiteProcessing {
  markets: readonly Market[]; notFromSubject: boolean; appliesLaws?: Record<string, Answer>;
  conditions: Partial<Record<Condition, { value: boolean; fact: string }>>; // fact = id of the cited fact or setting
}
export interface SelectedRequirement {
  entry: InfoRequirement; state: 'applies' | 'not_applicable' | 'not_verified'; citedFact: string | null;
  label: 'draft requirement list' | null;
}

export function selectRequirements(site: SiteProcessing, entries: readonly InfoRequirement[] = INFORMATION_REQUIREMENTS): SelectedRequirement[] {
  const out: SelectedRequirement[] = [];
  for (const entry of entries) {
    if (!entry.markets.some((m) => site.markets.includes(m))) continue;
    if (entry.appliesWhen === 'not_from_subject' && !site.notFromSubject) continue;
    const label = PRODUCTION_STATUSES.includes(entry.status) ? null : 'draft requirement list';
    if (entry.law && site.appliesLaws?.[entry.law] === 'no') {
      out.push({ entry, state: 'not_applicable', citedFact: `profile:${entry.law}=no`, label });
      continue;
    }
    if (!entry.condition) { out.push({ entry, state: 'applies', citedFact: null, label }); continue; }
    const c = site.conditions[entry.condition];
    if (!c) out.push({ entry, state: 'not_verified', citedFact: null, label });
    else out.push({ entry, state: c.value ? 'applies' : 'not_applicable', citedFact: c.fact, label });
  }
  return out;
}

export const requiredConcepts = (entries: readonly InfoRequirement[] = INFORMATION_REQUIREMENTS): string[] =>
  [...new Set(entries.flatMap((e) => e.concepts))].sort();
