// supabase/functions/_shared/jurisdiction/preconditions.ts
// Spec 2026-12-02 §7.7: an approved rule is not automatically room. Report only: runtime decide() never reads this
// and nothing is relaxed. Opportunity = approved rule + every precondition met by current facts. Hard floors and the
// customer's tighten settings always win. CortIQ's technical defaults, not legal advice.
import { OUTCOME_RANK, PRODUCTION_STATUSES } from './types.ts';
import type { Answer, Market, Purpose, Rule, Technique } from './types.ts';
import type { Method } from './methods.ts';
import { BASELINE, SHARING_PURPOSES } from './baseline.ts';
import { covers } from './decide.ts';

export const ASSESSMENT_KINDS = ['lia', 'dpia', 'tia'] as const;
export type AssessmentKind = typeof ASSESSMENT_KINDS[number];
export const AUTHOR_KINDS = ['customer', 'customer_counsel', 'cortiq_counsel', 'ai_agent'] as const;
export type AuthorKind = typeof AUTHOR_KINDS[number];

export type ParsedPrecondition =
  | { kind: 'profile'; law: string; answer: Answer }
  | { kind: 'assessment'; assessment: AssessmentKind }
  | { kind: 'notice'; concept: string }
  | { kind: 'opt_out_channel' } | { kind: 'gpc_honoured' } | { kind: 'vendor_terms_allow' } | { kind: 'coverage_sufficient' };

const SIMPLE = ['opt_out_channel', 'gpc_honoured', 'vendor_terms_allow', 'coverage_sufficient'] as const;

export function parsePrecondition(s: string): ParsedPrecondition | null {
  let m = /^profile:([a-z0-9_]+)=(yes|no|dont_know)$/.exec(s);
  if (m) return { kind: 'profile', law: m[1], answer: m[2] as Answer };
  m = /^assessment:([a-z]+)$/.exec(s);
  if (m) return (ASSESSMENT_KINDS as readonly string[]).includes(m[1]) ? { kind: 'assessment', assessment: m[1] as AssessmentKind } : null;
  // A notice precondition names one exact concept (no wildcard): it is checked against one policy-comparison result.
  m = /^notice:([a-z_]+(?:\.[a-z0-9_]+)+)$/.exec(s);
  if (m) return { kind: 'notice', concept: m[1] };
  const simple = SIMPLE.find((k) => k === s);
  return simple ? { kind: simple } : null;
}

export interface Assessment {
  kind: AssessmentKind; author: AuthorKind; purposes: readonly Purpose[]; methods: readonly Method[] | 'all';
  markets: readonly Market[]; validUntil: string; documentRef: string;
}
export interface DatedState { state: 'met' | 'unmet' | 'not_verified'; observedAt: string }
export interface PreconditionFacts {
  profile: Record<string, Answer>;
  assessments: readonly Assessment[];
  notices: Record<string, { mentioned: boolean; documentComplete: boolean; observedAt: string }>;
  optOutChannel: Partial<Record<Purpose, DatedState>>;
  gpcHonoured: Partial<Record<Purpose, DatedState>>;
  vendorTermsStricter: boolean | null; // from decideLayers(): decidingLayer === 'vendor_terms'; null = not evaluated
  coverage: Partial<Record<Market, 'sufficient' | 'partial' | 'insufficient' | 'not_measured'>>;
}
// Spec §4.5: observed and configured facts are stale after 35 days without a comparable run or re-read.
export const STALE_AFTER_DAYS = 35;

export interface Missing { precondition: string; why: 'unmet' | 'not_verified' | 'insufficient_coverage' | 'stale' | 'unknown_precondition' }
export type Room =
  | { status: 'opportunity'; floors: string[] }
  | { status: 'possible_room'; missing: Missing[]; floors: string[] }
  | { status: 'no_room'; reason: 'not_applicable' | 'not_looser' | 'tighten' | 'floor.eu_cross_site' };
export interface RoomInput {
  rule: Rule; market: Market; purpose: Purpose; method?: Method; technique: Technique; tighten?: string;
  facts: PreconditionFacts; now?: Date;
}

type Check = Missing['why'] | 'met';

function dated(s: DatedState | undefined, now: number): Check {
  if (!s) return 'not_verified';
  const at = Date.parse(s.observedAt);
  if (!Number.isFinite(at) || now - at > STALE_AFTER_DAYS * 86400e3) return 'stale';
  return s.state;
}

function check(p: ParsedPrecondition, input: RoomInput, now: number): Check {
  const f = input.facts;
  switch (p.kind) {
    case 'profile': {
      const a = f.profile[p.law];
      if (a === p.answer) return 'met';
      return a === undefined || a === 'dont_know' ? 'not_verified' : 'unmet';
    }
    case 'assessment': {
      const covering = f.assessments.filter((a) => a.kind === p.assessment && a.author !== 'ai_agent'
        && a.purposes.includes(input.purpose) && a.markets.includes(input.market)
        && (a.methods === 'all' || (input.method !== undefined && a.methods.includes(input.method))));
      if (covering.some((a) => Date.parse(a.validUntil) > now)) return 'met';
      return covering.length ? 'stale' : 'unmet';
    }
    case 'notice': {
      const n = f.notices[p.concept];
      if (!n) return 'not_verified';
      const at = Date.parse(n.observedAt);
      if (!Number.isFinite(at) || now - at > STALE_AFTER_DAYS * 86400e3) return 'stale';
      if (!n.documentComplete) return 'not_verified';
      return n.mentioned ? 'met' : 'unmet';
    }
    case 'opt_out_channel': return dated(f.optOutChannel[input.purpose], now);
    case 'gpc_honoured': return dated(f.gpcHonoured[input.purpose], now);
    case 'vendor_terms_allow': return f.vendorTermsStricter === null ? 'not_verified' : f.vendorTermsStricter ? 'unmet' : 'met';
    case 'coverage_sufficient': {
      const c = f.coverage[input.market];
      if (c === 'sufficient') return 'met';
      return c === undefined || c === 'not_measured' ? 'not_verified' : 'insufficient_coverage';
    }
  }
}

export function assessRoom(input: RoomInput): Room {
  const { rule, market, purpose } = input;
  const now = (input.now ?? new Date()).getTime();
  if (OUTCOME_RANK[rule.outcome] >= OUTCOME_RANK[BASELINE[purpose]]) return { status: 'no_room', reason: 'not_looser' };
  if (input.tighten === 'off' || (input.tighten === 'opt_in' && OUTCOME_RANK[rule.outcome] < OUTCOME_RANK.needs_opt_in)) {
    return { status: 'no_room', reason: 'tighten' };
  }
  if (market === 'eu' && input.technique.identifiers === 'cross_site' && OUTCOME_RANK[rule.outcome] < OUTCOME_RANK.needs_opt_in) {
    return { status: 'no_room', reason: 'floor.eu_cross_site' };
  }
  // After tighten and floors, the rule must cover the case: market, purpose, technique, a named method it lists, its
  // date, and a law the profile does not rule out. An unknown method is a missing fact below, never a match.
  if (!rule.markets.includes(market) || !rule.purposes.includes(purpose) || !covers(rule, input.technique)
    || (rule.methods && input.method !== undefined && !rule.methods.includes(input.method))
    || !(Date.parse(rule.effectiveFrom) <= now) || (rule.law && input.facts.profile[rule.law] === 'no')) {
    return { status: 'no_room', reason: 'not_applicable' };
  }
  const floors = SHARING_PURPOSES.has(purpose) ? ['floor.gpc_sharing'] : [];
  const missing: Missing[] = [];
  if (rule.methods && input.method === undefined) missing.push({ precondition: 'method', why: 'not_verified' });
  if (!PRODUCTION_STATUSES.includes(rule.status)) missing.push({ precondition: 'rule_approved', why: 'unmet' });
  for (const raw of rule.preconditions ?? []) {
    const p = parsePrecondition(raw);
    const result: Check = p ? check(p, input, now) : 'unknown_precondition';
    if (result !== 'met') missing.push({ precondition: raw, why: result });
  }
  return missing.length ? { status: 'possible_room', missing, floors } : { status: 'opportunity', floors };
}

// Wording is provisional until lawyer question L3 (spec §12); PR 5 owns the customer-facing copy.
export function roomLabel(room: Room): string {
  if (room.status === 'no_room') return `No room (${room.reason})`;
  if (room.status === 'opportunity') return 'Opportunity: every precondition is met by current facts';
  return `Possible room — missing: ${room.missing.map((m) => `${m.precondition} (${m.why.replace(/_/g, ' ')})`).join(', ')}`;
}
