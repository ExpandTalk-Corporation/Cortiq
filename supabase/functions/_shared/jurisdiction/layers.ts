// supabase/functions/_shared/jurisdiction/layers.ts
// Spec 2026-12-02 §7.4: law layer (decide()) + vendor-terms layer; the strictest outcome wins. Report only: no
// collector calls this, and runtime decide() is unchanged. CortIQ's technical defaults, not legal advice.
import { OUTCOME_RANK } from './types.ts';
import type { DecideInput, Decision, Market, Outcome, Pack, RuleRequirement, RuleStatus } from './types.ts';
import { decide } from './decide.ts';
import { usable } from './packs.ts';
import { RECOMMENDATIONS, VENDOR_TERMS_PACK } from './vendor-terms.ts';
import type { Recommendation } from './vendor-terms.ts';
import { termsOwnerFor } from '../vendor-signals.ts';

export interface LayerInput extends DecideInput { vendors?: readonly string[] } // tracking-vendors.ts ids
export interface VendorTermsHit {
  ruleId: string; vendor: string; market: Market; outcome: Outcome; status: RuleStatus; applies: boolean;
  requirements: readonly RuleRequirement[]; lawyerQuestions: readonly string[];
}
export interface RecommendationHit { id: string; vendor: string; market: Market; text: string; label: 'CortIQ recommendation' }
export interface LayeredDecision {
  law: Decision; vendorTerms: VendorTermsHit[]; recommendations: RecommendationHit[];
  result: Outcome; decidingLayer: 'law' | 'vendor_terms'; vendorTermsVersion: string;
}

export function decideLayers(input: LayerInput, terms: Pack = VENDOR_TERMS_PACK, recommendations: readonly Recommendation[] = RECOMMENDATIONS): LayeredDecision {
  const law = decide(input);
  const now = (input.now ?? new Date()).getTime();
  const owners = new Set((input.vendors ?? []).map(termsOwnerFor).filter((o): o is string => o !== null));
  const vendorTerms: VendorTermsHit[] = [];
  const recs: RecommendationHit[] = [];
  for (const market of law.markets) {
    for (const r of terms.rules) {
      if (r.kind !== 'vendor_terms' || !r.vendor || !owners.has(r.vendor)) continue;
      if (!r.markets.includes(market) || !r.purposes.includes(input.purpose)) continue;
      // Unknown method: a method-scoped vendor rule is shown only when it is stricter than the law layer (it can only
      // tighten). Its requirements otherwise need evidence of the method (AC9: no EC requirements without hashed_contact).
      if (r.methods && (input.method === undefined
        ? OUTCOME_RANK[r.outcome] <= OUTCOME_RANK[law.outcome] : !r.methods.includes(input.method))) continue;
      if (Date.parse(r.effectiveFrom) > now) continue;
      vendorTerms.push({ ruleId: `${r.id}@${r.version}`, vendor: r.vendor, market, outcome: r.outcome, status: r.status,
        applies: usable(r, !!input.testSite), requirements: r.requirements ?? [], lawyerQuestions: r.lawyerQuestions ?? [] });
    }
    for (const c of recommendations) {
      if (owners.has(c.vendor) && c.markets.includes(market) && c.purposes.includes(input.purpose)) {
        recs.push({ id: c.id, vendor: c.vendor, market, text: c.text, label: c.label });
      }
    }
  }
  let result: Outcome = law.outcome;
  let decidingLayer: LayeredDecision['decidingLayer'] = 'law';
  for (const h of vendorTerms) {
    if (h.applies && OUTCOME_RANK[h.outcome] > OUTCOME_RANK[result]) { result = h.outcome; decidingLayer = 'vendor_terms'; }
  }
  return { law, vendorTerms, recommendations: recs, result, decidingLayer, vendorTermsVersion: terms.version };
}
