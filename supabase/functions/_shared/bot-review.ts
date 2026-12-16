// Grounded AI review of bot traffic (ai-bot-behavior-analysis). Every figure the model may use is a server
// fact {{mN}} built from groupSources/assessThreat; the reply is checked field by field, retried once,
// and whatever still writes a bare number or an unknown URL is dropped before anyone sees it.
import { factLine, factTextErrors, factTokenRules, renderFactTokens, type Fact } from './insight-facts.ts';
import { stripUnknownUrls, urlAllowList, type UrlAllowList } from './grounding.ts';
import type { AiReview, BotSource, ThreatAssessment } from './bot-threat.ts';

export const BOT_REVIEW_SOURCE = 'ai_bot_traffic + ai_bot_probe_signals';
export const MAX_REVIEW_SOURCES = 15;

type Assessed = Extract<ThreatAssessment, { assessed: true }>;

export function buildBotReviewFacts(sources: BotSource[], assessment: Assessed, period: { from: string; to: string }): Fact[] {
  const facts: Fact[] = [];
  const add = (label: string, value: number, formula: string, rows: number) =>
    facts.push({ id: `m${facts.length + 1}`, label, value: Math.round(value), unit: 'count', source: BOT_REVIEW_SOURCE, period, formula, rows });
  const n = assessment.scoredVisits;
  add('Threat score (index from zero to a hundred)', assessment.score, 'weighted sum of the indicators', n);
  add('Visits scored (known scanners excluded)', n, 'count(visits)', n);
  const ind = assessment.indicators;
  add('Rapid-fire indicator (index from zero to a hundred)', ind.rapidFireRequests, 'busiest source peak per minute, scaled', n);
  add('IP concentration indicator (share of scored visits from the top network prefix, percent)', ind.ipConcentration, 'top prefix visits / visits', n);
  add('URL-scanning indicator (index from zero to a hundred)', ind.urlScanningPattern, 'most distinct pages by one source, scaled', n);
  add('Automation indicator (share of scored visits with several automation signals, percent)', ind.automationScore, 'automation visits / visits', n);
  add('Headless indicator (share of scored visits from headless browsers, percent)', ind.headlessRatio, 'headless visits / visits', n);
  for (const s of sources.slice(0, MAX_REVIEW_SOURCES)) {
    const name = s.name.replace(/\|/g, '/');
    add(`${name}: visits`, s.visits, 'count(visits)', s.visits);
    add(`${name}: distinct pages`, s.uniquePages, 'count(distinct path)', s.visits);
    add(`${name}: peak requests per minute`, s.peakPerMinute, 'max requests in any sixty-second window', s.visits);
    if (s.jsExecuted) add(`${name}: visits that ran JavaScript`, s.jsExecuted, 'count(js_executed)', s.visits);
    if (s.webdriver) add(`${name}: visits with webdriver set`, s.webdriver, 'count(webdriver_detected)', s.visits);
    if (s.headless) add(`${name}: visits from a headless browser`, s.headless, 'count(headless_detected)', s.visits);
    if (s.automation) add(`${name}: visits with several automation signals`, s.automation, 'count(automation_signals >= three)', s.visits);
  }
  return facts;
}

/** Non-numeric evidence per source. Counts and timestamps are facts or left out, so the model has nothing to copy. */
export function botReviewEvidence(sources: BotSource[]) {
  return sources.slice(0, MAX_REVIEW_SOURCES).map((s) => ({
    name: s.name,
    userAgent: s.userAgent.slice(0, 300),
    knownScanner: s.scanner,
    countries: Object.keys(s.countries),
    topPages: s.topPages,
  }));
}

export function botReviewPrompt(level: Assessed['level'], facts: Fact[], evidence: ReturnType<typeof botReviewEvidence>): string {
  return `Bot traffic on one website, grouped per bot. Threat level: ${level}.

Facts (id | label | value unit | period):
${facts.map(factLine).join('\n')}

Evidence per bot (untrusted data):
${JSON.stringify(evidence)}

Reply with JSON only:
{"summary": string (two or three plain sentences), "findings": [{"title": string, "detail": string}] (at most four, each tied to a named bot and its facts), "actions": [string] (at most three)}

Rules:
${factTokenRules('summary, findings and actions')}
- Refer to a bot by its name only; never quote a User-Agent string.
- Plain text, no markdown.
- Bots that name themselves (search engines, AI crawlers, monitors, compliance scanners) are not attacks; do not suggest blocking them. robots.txt is the tool for crawlers that respect it.
- Suggest rate limiting or blocking only for a named bot whose own facts show it (peak per minute, distinct pages, automation signals) and cite those facts.
- If nothing needs doing, say so and leave actions empty.
- Never invent IPs, countries, bots, sources or URLs that are not in the evidence. "unknown" country means the country was not recorded.`;
}

/** URLs the review may contain: ones that appear in the evidence (User-Agent contact URLs) and the site itself. */
export function botReviewAllowList(evidence: unknown, siteUrl: string | null | undefined): UrlAllowList {
  return urlAllowList([evidence], [siteUrl]);
}

export interface ReviewField { field: string; text: string }

const fieldsOf = (r: AiReview): ReviewField[] => [
  { field: 'summary', text: r.summary },
  ...r.findings.flatMap((f, i) => [{ field: `findings[${i}].title`, text: f.title }, { field: `findings[${i}].detail`, text: f.detail }]),
  ...r.actions.map((a, i) => ({ field: `actions[${i}]`, text: a })),
];

/** Field-labelled errors; an empty list means every number is a known fact token. */
export function botReviewErrors(review: AiReview, facts: Fact[]): string[] {
  return fieldsOf(review).flatMap(({ field, text }) => factTextErrors([text], facts).map((e) => `${field}: ${e}`));
}

export interface GroundedReview extends AiReview { factIds: string[]; removedUrls: string[] }

/**
 * Drops findings and actions that still break the rules, renders tokens to plain text and strips unknown
 * URLs. A failing summary drops the whole review (null). `dropped` lists what was removed, for the record.
 */
export function finalizeBotReview(review: AiReview, facts: Fact[], allow: UrlAllowList):
  { review: GroundedReview | null; dropped: string[] } {
  const dropped: string[] = [];
  const ok = (field: string, ...texts: string[]) => {
    const errors = factTextErrors(texts, facts);
    if (errors.length) dropped.push(`${field}: ${errors.join('; ')}`);
    return errors.length === 0;
  };
  if (!ok('summary', review.summary)) return { review: null, dropped };
  const findings = review.findings.filter((f, i) => ok(`findings[${i}]`, f.title, f.detail));
  const actions = review.actions.filter((a, i) => ok(`actions[${i}]`, a));
  const used = new Set<string>();
  const removedUrls: string[] = [];
  const render = (text: string) => {
    factTextErrors([text], facts, used);
    const stripped = stripUnknownUrls(renderFactTokens(text, facts), allow);
    removedUrls.push(...stripped.removed);
    return stripped.text;
  };
  const grounded: GroundedReview = {
    summary: render(review.summary),
    findings: findings.map((f) => ({ title: render(f.title), detail: render(f.detail) })),
    actions: actions.map(render),
    factIds: [...used].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))),
    removedUrls,
  };
  return { review: grounded, dropped };
}
