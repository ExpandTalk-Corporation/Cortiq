// supabase/functions/_shared/jurisdiction/vendor-terms.ts
// Spec 2026-12-02 §7.4: the vendor-terms layer. Same Rule shape as the law pack plus kind/vendor/requirements.
// Customers cannot relax vendor terms (relaxable is always false; exceptions are never read for them).
// effectiveFrom is the day CortIQ recorded the terms unless a source names a later start. Every statement is a
// hypothesis until reviewed. CortIQ's technical defaults, not legal advice.
import type { Market, Pack, Purpose, Rule } from './types.ts';
import { MARKETS } from './types.ts';

export const VENDOR_TERMS_VERSION = '2026.12.03-1';
const EUCP = { title: 'Google EU user consent policy', ref: 'https://www.google.com/about/company/user-consent-policy/', checked: '2026-12-03' };
const EUCP_HELP = { title: 'Google Ads Help: Updates to consent mode for traffic in European Economic Area (EEA)', ref: 'https://support.google.com/google-ads/answer/13695607', checked: '2026-12-03' };
const VERIFY_SIGNALS = { title: 'Google Ads Help: Verify your consent signals for EEA users', ref: 'https://support.google.com/google-ads/answer/16142339', checked: '2026-12-03' };
const IP_ADS = { title: 'Google Analytics Help: Updates to Google Analytics Data Controls (IP addresses flow to linked Google Ads)', ref: 'https://support.google.com/analytics/answer/17016975', checked: '2026-12-03' };
const EC_SETUP = { title: 'Google Ads Help: Set up enhanced conversions for web using the Google tag (customer data terms)', ref: 'https://support.google.com/google-ads/answer/13258081', checked: '2026-12-03' };
const CDP = { title: 'Google Advertising Policies Help: Customer data policies (disclosure requirement)', ref: 'https://support.google.com/adspolicy/answer/7475709', checked: '2026-12-03' };
const EEA_UK_CH: readonly Market[] = ['eu', 'uk', 'ch'];

const BASE = {
  version: 1, kind: 'vendor_terms' as const, vendor: 'google', status: 'draft' as const, law: null, relaxable: false,
  requiredLegalBasis: null, approval: null, effectiveFrom: '2026-12-02',
  // Vendor terms are not technique-scoped: they cover the most invasive technique.
  technique: { storage: 'persistent' as const, identifiers: 'cross_site' as const },
};

const RULES: Rule[] = [
  { ...BASE, id: 'google.eucp.personalization', markets: EEA_UK_CH, purposes: ['ad_personalization'], outcome: 'needs_opt_in',
    sources: [EUCP, EUCP_HELP],
    uncertainties: ['Google applies the policy to EEA, UK and Swiss end users; how it treats visitors outside these markets of an EU-established advertiser is not covered by the policy text.'],
    assessment: 'Hypothesis: under Google\'s EU user consent policy, personalised advertising for EEA, UK and Swiss end users needs consent, whatever the method (cookies, identifiers or IP address).' },
  { ...BASE, id: 'google.eucp.measurement', markets: EEA_UK_CH, purposes: ['ad_measurement'], outcome: 'allowed',
    sources: [EUCP, EUCP_HELP],
    uncertainties: ['The policy asks for consent to cookies or other local storage "where legally required" and to personal data used for personalization of ads; it names no separate consent requirement for measurement, so this rule never decides on its own.'],
    assessment: 'Hypothesis: for ad measurement Google\'s policy defers to what the law requires (storage "where legally required"), so this layer adds no outcome of its own and the law layer decides.' },
  { ...BASE, id: 'google.consent_signals', markets: ['eu'], purposes: ['ad_measurement', 'ad_personalization'], outcome: 'allowed',
    requirements: [{ id: 'google.verified_consent_signals', text: 'For EEA traffic, the advertiser sends consent signals Google can use (Consent Mode or TCF).' }],
    sources: [EUCP_HELP, VERIFY_SIGNALS],
    uncertainties: ['Google\'s consent-mode update page (13695607) speaks only of EEA traffic; the verify page (16142339) lists the EEA, UK and Switzerland as consent regions. Whether Google expects verified signals for UK and Swiss traffic was not confirmed, so CortIQ treats a check there as a CortIQ recommendation, not a Google requirement.'],
    assessment: 'Hypothesis: for EEA traffic Google expects verified consent signals from the advertiser; a missing signal is a requirement gap under the vendor terms, not a legal finding.' },
  { ...BASE, id: 'google.ip_based_ads', markets: EEA_UK_CH, purposes: ['ad_measurement', 'ad_personalization'], methods: ['ip_address'],
    outcome: 'allowed', effectiveFrom: '2026-08-03', lawyerQuestions: ['L7'],
    requirements: [{ id: 'google.ip_use_disclosed', text: 'IP addresses received through Google tags are used for ads measurement and personalization; the notice and consent texts should cover that use.' }],
    sources: [IP_ADS],
    uncertainties: ['No official Google page naming the EEA, UK and Swiss rollout was found on 2026-12-03; the start date 2026-08-03 ("on or shortly after") comes from Google\'s service email to AdSense publishers of 2026-06-17 as reported by trade press. The cited Google page confirms only that tag-collected IP addresses flow to the linked Google Ads account.', 'Effect on rule packs and notices is lawyer question L7.'],
    assessment: 'Hypothesis: since Google began launching IP-based ads measurement and personalization, an IP address sent to Google through a tag serves both ad purposes; the outcome stays with the other layers until L7 is answered.' },
  { ...BASE, id: 'google.ec_terms', markets: [...MARKETS], purposes: ['ad_measurement'], methods: ['hashed_contact'], outcome: 'allowed',
    requirements: [
      { id: 'google.customer_data_terms', text: 'Google\'s customer data terms are accepted in the Google Ads account.' },
      { id: 'google.ec_notice', text: 'The privacy notice mentions sharing hashed contact data with Google for ad measurement.' },
    ],
    sources: [EC_SETUP, CDP],
    uncertainties: ['Whether the terms are accepted is visible only through the Google Ads API or the customer\'s declaration (spec §8.4).'],
    assessment: 'Hypothesis: sending hashed contact data (Enhanced Conversions) requires the advertiser to accept Google\'s customer data terms and to mention the sharing in its notice.' },
];

export const VENDOR_TERMS_PACK: Pack = { version: VENDOR_TERMS_VERSION, rules: RULES };

export interface Recommendation {
  id: string; vendor: string; markets: readonly Market[]; purposes: readonly Purpose[]; text: string; label: 'CortIQ recommendation';
}
export const RECOMMENDATIONS: readonly Recommendation[] = [
  { id: 'cortiq.google.consent_signals', vendor: 'google', markets: ['uk', 'ch'], purposes: ['ad_measurement', 'ad_personalization'],
    text: 'Send Consent Mode signals for UK and Swiss traffic as well. Google\'s consent-signal requirement is written for EEA traffic.',
    label: 'CortIQ recommendation' },
];
