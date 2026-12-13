// supabase/functions/_shared/tracking-check/owner-risk.ts
// Spec 2026-12-12 §5: the site owner's view — all five levels, page sensitivity and CortIQ's suggestions. Stored in
// tracking_check_owner_risk (owner-only RLS, gated by privacy_risk_enabled), never in the run summary or the shared
// report. Erasable TS only.
import { assessPage, maxLevel, riskPageFrom } from '../privacy-intel/observation-classes.ts';
import type { RiskObservation, RiskPage } from '../privacy-intel/observation-classes.ts';
import { RISK_RULES_VERSION } from '../privacy-intel/risk.ts';
import type { ObservationClass, RiskLevel } from '../privacy-intel/risk.ts';
import { SENSITIVITY_TERMS_VERSION } from '../privacy-intel/sensitivity-terms.ts';
import type { Art9Category, MatchedIn, Sensitivity, SensitivityLevel } from '../privacy-intel/sensitivity-terms.ts';
import { decisionsFor, effectiveDecisions, exactPattern } from '../privacy-intel/sensitive-paths.ts';
import type { SensitivePathDecision } from '../privacy-intel/sensitive-paths.ts';
import type { ConsentState, SiteObservation } from './types.ts';

export interface OwnerRiskObservation {
  cls: ObservationClass; state: ConsentState; level: RiskLevel; confirmed: boolean; ruleId: string;
  host: string; endpoint: string | null; vendorId: string | null; identifier: string | null; name: string | null;
  pageParams: string[]; referrer: boolean; eventName: boolean; category: Art9Category | null; term: string | null;
}
export interface OwnerRiskPage {
  path: string;
  sensitivity: { level: SensitivityLevel; category: Art9Category | null; source: Sensitivity['source']; term: string | null; where: MatchedIn | null; checkManually: boolean };
  maxLevel: RiskLevel | null; observations: OwnerRiskObservation[];
  undetermined: { state: ConsentState; host: string; vendorId: string | null }[];
}
export interface SensitiveSuggestion { path_pattern: string; category: Art9Category; matched_term: string }
export interface OwnerRiskSection {
  version: string; termsVersion: string; pagesTested: number; pages: OwnerRiskPage[];
  suggestions: SensitiveSuggestion[]; truncated: boolean;
}
export const OWNER_RISK_MAX_OBSERVATIONS = 1000;
export const OWNER_SUGGESTIONS_MAX = 50;

const flat = (o: RiskObservation): OwnerRiskObservation => ({
  cls: o.cls, state: o.state, level: o.assessment.level, confirmed: o.assessment.confirmed, ruleId: o.assessment.ruleId,
  host: o.evidence.host, endpoint: o.evidence.endpoint ? o.evidence.endpoint.slice(0, 200) : null,
  vendorId: o.evidence.vendorId, identifier: o.evidence.identifier, name: o.evidence.name ? o.evidence.name.slice(0, 100) : null,
  pageParams: o.evidence.pageParams, referrer: o.evidence.referrer, eventName: o.evidence.eventName,
  category: o.evidence.category, term: o.evidence.term,
});
const topLevel = (obs: OwnerRiskObservation[]): RiskLevel | null =>
  obs.reduce<RiskLevel | null>((m, o) => (m === null || o.level > m ? o.level : m), null);

export function ownerRiskSection(target: SiteObservation,
  ctx: { preset: Art9Category | null; decisions: readonly SensitivePathDecision[] }): OwnerRiskSection | null {
  if (!target.pages.some((p) => p.browser)) return null;
  const siteHost = new URL(target.origin).hostname;
  const input = target.pages.filter((p) => !p.legacy && !p.failed)
    .map(riskPageFrom).filter((p): p is RiskPage => !!p && p.states.length > 0);
  if (input.length === 0) return null;
  let budget = OWNER_RISK_MAX_OBSERVATIONS;
  let truncated = false;
  const pages: OwnerRiskPage[] = [];
  const suggestions: SensitiveSuggestion[] = [];
  const seenSuggestion = new Set<string>();
  for (const p of input) {
    const r = assessPage(p, { siteHost, preset: ctx.preset, decisions: ctx.decisions });
    const s = r.sensitivity;
    if (s.level === 'suggested' && s.source === 'term' && s.category && s.term) {
      const pattern = exactPattern(p.path);
      const key = `${pattern}|${s.category}`;
      const decided = pattern && decisionsFor(p.path, ctx.decisions).some((d) => d.category === s.category);
      if (pattern && !decided && !seenSuggestion.has(key) && suggestions.length < OWNER_SUGGESTIONS_MAX) {
        seenSuggestion.add(key);
        suggestions.push({ path_pattern: pattern, category: s.category, matched_term: s.term });
      }
    }
    if (r.observations.length === 0 && r.undetermined.length === 0 && s.level === 'none' && !s.checkManually) continue;
    const obs = r.observations.map(flat).sort((a, b) => b.level - a.level || a.cls.localeCompare(b.cls) || a.host.localeCompare(b.host));
    const kept = obs.slice(0, Math.max(0, budget));
    if (kept.length < obs.length) truncated = true;
    budget -= kept.length;
    pages.push({
      path: p.path,
      sensitivity: { level: s.level, category: s.category, source: s.source, term: s.term, where: s.where, checkManually: s.checkManually },
      maxLevel: maxLevel(r.observations), observations: kept, undetermined: r.undetermined,
    });
  }
  pages.sort((a, b) => (b.maxLevel ?? 0) - (a.maxLevel ?? 0) || a.path.localeCompare(b.path));
  return { version: RISK_RULES_VERSION, termsVersion: SENSITIVITY_TERMS_VERSION, pagesTested: input.length, pages, suggestions, truncated };
}

/** UI overlay for decisions made after the run (the preset is applied at run time only). */
export function applyDecisions(section: OwnerRiskSection, decisions: readonly SensitivePathDecision[]): OwnerRiskSection {
  const pages = section.pages.map((p) => {
    const own = effectiveDecisions(p.path, decisions);
    if (p.sensitivity.source === 'preset' || own.length === 0) return p;
    const confirmed = own.find((d) => d.status === 'confirmed');
    if (confirmed) {
      const observations = p.observations.map((o) =>
        (o.cls === 'sensitive_transfer' && (!o.category || o.category === confirmed.category) ? { ...o, confirmed: true } : o));
      return { ...p, sensitivity: { ...p.sensitivity, level: 'confirmed' as const, source: 'customer' as const, category: confirmed.category }, observations };
    }
    const rejected = new Set(own.filter((d) => d.status === 'rejected').map((d) => d.category));
    const observations = p.observations.filter((o) => !(o.cls === 'sensitive_transfer' && o.category && rejected.has(o.category)));
    const sensitivity = p.sensitivity.category && rejected.has(p.sensitivity.category) && p.sensitivity.level !== 'none'
      ? { ...p.sensitivity, level: 'none' as const, category: null, source: null, term: null, where: null, checkManually: true }
      : p.sensitivity;
    return { ...p, sensitivity, observations, maxLevel: topLevel(observations) };
  });
  const suggestions = section.suggestions.filter((s) =>
    !decisionsFor(s.path_pattern, decisions).some((d) => d.category === s.category && d.status !== 'suggested'));
  return { ...section, pages, suggestions };
}
