// supabase/functions/_shared/privacy-intel/policy-terms.ts
// Spec 2026-12-02 §5.4: concepts a policy comparison looks for, with English and Swedish aliases, plus lifetime
// patterns. Matching is literal on normalised text with whole-word boundaries; no AI interpretation. A hit on a weak
// (generic) alias only, or text in another language, is "check manually", never a pass. Ids are the concept ids the
// information-requirements catalogue uses (a test keeps every required concept resolvable). Erasable TS only.

export const POLICY_TERMS_VERSION = '2026.12.03-1';
export interface PolicyTerm { id: string; en: readonly string[]; sv: readonly string[]; weak?: readonly string[] }
export type PolicyLang = 'en' | 'sv' | 'other';

export const POLICY_TERMS: readonly PolicyTerm[] = [
  { id: 'controller.identity', en: ['data controller', 'controller of your personal data'], sv: ['personuppgiftsansvarig', 'personuppgiftsansvarige', 'personuppgiftsansvariga'] },
  { id: 'controller.contact', en: ['contact us', 'contact details'], sv: ['kontakta oss', 'kontaktuppgifter'] },
  { id: 'dpo.contact', en: ['data protection officer'], sv: ['dataskyddsombud', 'dataskyddsombudet'] },
  { id: 'purpose.processing', en: ['purpose', 'purposes'], sv: ['ändamål', 'ändamålet', 'ändamålen', 'syfte', 'syftet', 'syftena'], weak: ['purpose', 'syfte', 'syftet', 'syftena'] },
  { id: 'purpose.statistics', en: ['statistics', 'analytics'], sv: ['statistik', 'analys'] },
  { id: 'purpose.marketing', en: ['marketing', 'advertising'], sv: ['marknadsföring', 'annonsering', 'reklam'] },
  { id: 'legal_basis.consent', en: ['consent'], sv: ['samtycke', 'samtycket'] },
  { id: 'legal_basis.legitimate_interest', en: ['legitimate interest', 'legitimate interests'], sv: ['berättigat intresse', 'berättigade intressen'] },
  { id: 'legal_basis.contract', en: ['performance of a contract'], sv: ['fullgöra avtal', 'fullgörande av avtal'] },
  { id: 'legal_basis.legal_obligation', en: ['legal obligation'], sv: ['rättslig förpliktelse'] },
  { id: 'legitimate_interest.balancing', en: ['balancing test', 'legitimate interests assessment'], sv: ['intresseavvägning'] },
  { id: 'data_category.personal_data', en: ['personal data', 'categories of personal data'], sv: ['personuppgifter', 'kategorier av personuppgifter'], weak: ['personal data', 'personuppgifter'] },
  { id: 'data_category.ip_address', en: ['ip address'], sv: ['ip adress', 'ip adressen', 'ip adresser', 'ip adresserna'] },
  { id: 'data_category.cookie', en: ['cookie', 'cookies'], sv: ['kaka', 'kakan', 'kakor', 'kakorna', 'cookie', 'cookien', 'cookies'] },
  { id: 'recipient.processor', en: ['processor', 'processors', 'recipients'], sv: ['personuppgiftsbiträde', 'personuppgiftsbiträden', 'mottagare'] },
  { id: 'recipient.third_party', en: ['third party', 'third parties'], sv: ['tredje part', 'tredje parter'] },
  { id: 'transfer.third_country', en: ['third country', 'third countries', 'outside the eu', 'outside the eea'], sv: ['tredjeland', 'tredjeländer', 'tredje land', 'utanför eu', 'utanför ees'] },
  { id: 'transfer.safeguards', en: ['standard contractual clauses', 'adequacy decision', 'data privacy framework'], sv: ['standardavtalsklausuler', 'adekvat skyddsnivå'] },
  { id: 'retention.period', en: ['retention period', 'retain', 'stored for', 'storage period', 'deleted after'], sv: ['lagringstid', 'lagringstiden', 'sparas', 'bevaras', 'raderas efter'], weak: ['retain', 'sparas', 'bevaras'] },
  { id: 'right.access', en: ['right of access', 'access to your personal data'], sv: ['rätt till tillgång', 'registerutdrag'] },
  { id: 'right.rectification', en: ['rectification'], sv: ['rättelse'] },
  { id: 'right.erasure', en: ['erasure', 'right to be forgotten'], sv: ['radering', 'bli bortglömd'] },
  { id: 'right.restriction', en: ['restriction of processing'], sv: ['begränsning av behandling', 'begränsning av behandlingen'] },
  { id: 'right.objection', en: ['right to object', 'object to'], sv: ['invända', 'invändning', 'göra invändningar'] },
  { id: 'right.portability', en: ['data portability'], sv: ['dataportabilitet'] },
  { id: 'right.withdraw_consent', en: ['withdraw your consent', 'withdraw consent'], sv: ['återkalla ditt samtycke', 'återkalla samtycket', 'återkalla'], weak: ['återkalla'] },
  { id: 'right.complaint', en: ['supervisory authority', 'lodge a complaint', 'information commissioner'], sv: ['tillsynsmyndighet', 'tillsynsmyndigheten', 'integritetsskyddsmyndigheten', 'imy'] },
  { id: 'right.complaint_controller', en: ['complain to us', 'complaint to us'], sv: ['klaga till oss', 'klagomål till oss'] },
  { id: 'provision.requirement', en: ['statutory requirement', 'contractual requirement', 'obliged to provide'], sv: ['lagstadgat krav', 'avtalsenligt krav', 'skyldig att lämna'] },
  { id: 'source.origin', en: ['source of the personal data', 'obtained from', 'collected from'], sv: ['hämtats från', 'inhämtats från', 'källa'], weak: ['collected from', 'källa'] },
  { id: 'automated_decision.profiling', en: ['automated decision', 'automated decision making', 'profiling'], sv: ['automatiserat beslutsfattande', 'profilering'] },
  { id: 'collection_means.technology', en: ['similar technologies', 'tracking technologies'], sv: ['liknande tekniker', 'spårningsteknik'] },
  { id: 'sale_or_share.ccpa', en: ['sell or share', 'do not sell or share', 'sale of personal information'], sv: [] },
];

/** NFKC, soft hyphens removed, lower case, dashes and hyphens → space, collapsed whitespace. */
export const normalise = (text: string): string =>
  text.normalize('NFKC').replace(/­/g, '').toLowerCase().replace(/[\u2010-\u2015\-]/g, ' ').replace(/\s+/g, ' ').trim();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const wordRe = (alias: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${escape(normalise(alias))}(?![\\p{L}\\p{N}])`, 'gu');

export function findConcepts(text: string, lang: PolicyLang): { id: string; alias: string; index: number; weak: boolean }[] {
  if (lang === 'other') return [];
  const t = normalise(text);
  const hits: { id: string; alias: string; index: number; weak: boolean }[] = [];
  for (const term of POLICY_TERMS) {
    for (const alias of term[lang]) {
      for (const m of t.matchAll(wordRe(alias))) hits.push({ id: term.id, alias, index: m.index ?? 0, weak: !!term.weak?.includes(alias) });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

const conceptMatches = (concept: string, id: string) => concept.endsWith('.*') ? id.startsWith(concept.slice(0, -1)) : id === concept;

/** Presence of one concept ('ns.*' = any term in the namespace). Never a pass on uncertain evidence. */
export function conceptStatus(text: string, lang: PolicyLang, concept: string): 'mentioned' | 'not_mentioned' | 'check_manually' {
  if (lang === 'other') return 'check_manually';
  const hits = findConcepts(text, lang).filter((h) => conceptMatches(concept, h.id));
  if (!hits.length) return 'not_mentioned';
  return hits.some((h) => !h.weak) ? 'mentioned' : 'check_manually';
}

export const termResolves = (concept: string): boolean => POLICY_TERMS.some((t) => conceptMatches(concept, t.id));

/** From <html lang>, else from strong term hits (more Swedish than English → sv, and vice versa; none or a tie → other). */
export function detectLang(htmlLang: string | null | undefined, text: string): PolicyLang {
  const code = String(htmlLang || '').trim().slice(0, 2).toLowerCase();
  if (code) return code === 'sv' ? 'sv' : code === 'en' ? 'en' : 'other';
  const strong = (lang: 'en' | 'sv') => findConcepts(text, lang).filter((h) => !h.weak).length;
  const sv = strong('sv'), en = strong('en');
  return sv > en ? 'sv' : en > sv ? 'en' : 'other';
}

const DAY = 86_400;
const UNITS: [RegExp, number][] = [
  [/^(years?|yrs?|år)$/, 365 * DAY], [/^(months?|mos?|månad|månader|mån|mnd)$/, 30 * DAY], [/^(days?|dag|dagar|dygn)$/, DAY],
  [/^(hours?|hrs?|timme|timmar|tim)$/, 3600], [/^(minutes?|mins?|minut|minuter)$/, 60],
];
const UNIT_WORDS = 'years?|yrs?|år|months?|mos?|månad|månader|mån|mnd|days?|dag|dagar|dygn|hours?|hrs?|timme|timmar|tim|minutes?|mins?|minut|minuter';
// Written-out amounts 1–20 ("two years", "två år", "ett dygn").
const NUMBER_WORDS: Readonly<Record<string, number>> = Object.fromEntries([
  ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
    'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'],
  ['ett', 'två', 'tre', 'fyra', 'fem', 'sex', 'sju', 'åtta', 'nio', 'tio', 'elva', 'tolv', 'tretton', 'fjorton', 'femton',
    'sexton', 'sjutton', 'arton', 'nitton', 'tjugo'],
].flatMap((words) => words.map((w, i) => [w, i + 1])).concat([['en', 1]]));
const AMOUNT = String.raw`\d+|` + Object.keys(NUMBER_WORDS).join('|');
const EDGE_L = String.raw`(?<![\p{L}\p{N}])`, EDGE_R = String.raw`(?![\p{L}\p{N}])`;
const LIFETIME = new RegExp(String.raw`${EDGE_L}(${AMOUNT})\s(${UNIT_WORDS})${EDGE_R}|${EDGE_L}(session|sessionscookie|sessionskaka)${EDGE_R}`, 'gu');
const JOIN = /^ (and|och) $/;

type Lifetime = { seconds: number | 'session'; text: string; index: number };
/** Lifetimes written in a policy ("2 years", "13 mån", "två år", "1 year and 1 month", "session"). Months count as 30
 *  days, years as 365. Amounts joined by "and"/"och" with a smaller unit after it add up; a comma starts a new value. */
export function parseLifetimes(text: string): Lifetime[] {
  const t = normalise(text);
  const out: (Lifetime & { unit: number; end: number })[] = [];
  for (const m of t.matchAll(LIFETIME)) {
    const index = m.index ?? 0, end = index + m[0].length;
    if (m[3]) { out.push({ seconds: 'session', text: m[0], index, unit: 0, end }); continue; }
    const unit = UNITS.find(([re]) => re.test(m[2]))![1];
    const seconds = (/^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1]]) * unit;
    const prev = out[out.length - 1];
    if (prev && typeof prev.seconds === 'number' && unit < prev.unit && JOIN.test(t.slice(prev.end, index))) {
      Object.assign(prev, { seconds: prev.seconds + seconds, text: t.slice(prev.index, end), unit, end });
      continue;
    }
    out.push({ seconds, text: m[0], index, unit, end });
  }
  return out.map(({ seconds, text, index }) => ({ seconds, text, index }));
}
