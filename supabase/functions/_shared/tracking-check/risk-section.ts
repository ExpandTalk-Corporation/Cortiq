// supabase/functions/_shared/tracking-check/risk-section.ts
// Spec 2026-12-12 §5: the public Tracking Check's "CortIQ's technical risk assessment" — levels 1–4 from the target
// site's browser pages, through publicView(). Sensitivity, level 5, matched terms and categories never reach this
// section: the page preset is null and publicView() drops them (tracking-check-risk-section.test.mjs). Erasable TS only.
import { assessPage, publicView, riskPageFrom } from '../privacy-intel/observation-classes.ts';
import type { PublicRiskObservation, RiskPage } from '../privacy-intel/observation-classes.ts';
import { RISK_HEADING, RISK_RULES_VERSION } from '../privacy-intel/risk.ts';
import type { SiteObservation } from './types.ts';

export interface RiskSection { heading: string; version: string; pagesTested: number; observations: PublicRiskObservation[]; truncated: boolean }
export const RISK_SECTION_MAX = 500;

export function riskSection(target: SiteObservation): RiskSection | null {
  if (!target.pages.some((p) => p.browser)) return null;
  const siteHost = new URL(target.origin).hostname;
  const pages = target.pages.filter((p) => !p.legacy && !p.failed)
    .map(riskPageFrom).filter((p): p is RiskPage => !!p && p.states.length > 0);
  // I-1: the initial guard only checks that *some* page had a browser observation at all; after dropping
  // legacy/failed pages and states with no usable state, nothing may be left to report on — a degenerate run,
  // not a clean "no findings" run, so it must not claim "0 pages tested ... saw none of the observation types".
  if (pages.length === 0) return null;
  const all = pages.flatMap((p) => publicView(assessPage(p, { siteHost, preset: null })));
  all.sort((a, b) => b.level - a.level || a.path.localeCompare(b.path) || a.cls.localeCompare(b.cls)
    || a.state.localeCompare(b.state) || a.host.localeCompare(b.host));
  return {
    heading: RISK_HEADING, version: RISK_RULES_VERSION, pagesTested: pages.length,
    observations: all.slice(0, RISK_SECTION_MAX), truncated: all.length > RISK_SECTION_MAX,
  };
}
