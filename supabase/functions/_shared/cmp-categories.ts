// supabase/functions/_shared/cmp-categories.ts
// Spec 2026-12-02 §13a: each CMP's categories → purposes (and Consent Mode signals where the CMP sets them). The site's
// own configuration decides which categories exist and, where it says so, what each covers; the default map fills the
// rest and every such mapping is labelled. A custom group's name can suggest purposes (a guess, always checked
// manually); a group with no keyword hit is never given a purpose. Erasable TS only.
// CortIQ's technical defaults, not legal advice.
import type { Purpose } from './jurisdiction/types.ts';

export const CMP_CATEGORIES_VERSION = '2026.12.03-1';
export const CMP_IDS = ['cortiq', 'cortiq_wp', 'cookiebot', 'onetrust'] as const;
export type CmpId = typeof CMP_IDS[number];
export type ConsentModeSignal = 'ad_storage' | 'ad_user_data' | 'ad_personalization' | 'analytics_storage'
  | 'functionality_storage' | 'personalization_storage' | 'security_storage';

export interface CmpCategoryDef {
  id: string; label: string; purposes: readonly Purpose[]; signals: readonly ConsentModeSignal[]; necessary: boolean; checkManually: boolean;
}
export type MappingSource = 'site_configuration' | 'default_mapping' | 'group_name' | 'unknown';
export interface ResolvedCategory extends CmpCategoryDef { mapping: MappingSource; note: string | null }
export interface CmpConfig {
  categories: { id: string; name?: string; purposes?: readonly Purpose[]; signals?: readonly ConsentModeSignal[] }[];
}

const STATS: readonly Purpose[] = ['statistics', 'conversion'];
const ADS: readonly Purpose[] = ['ad_measurement', 'ad_personalization', 'ad_platform_sharing', 'attribution'];
const AD_SIGNALS: readonly ConsentModeSignal[] = ['ad_storage', 'ad_user_data', 'ad_personalization'];
const PREF_SIGNALS: readonly ConsentModeSignal[] = ['functionality_storage', 'personalization_storage'];
const cat = (id: string, label: string, purposes: readonly Purpose[], signals: readonly ConsentModeSignal[], necessary = false, checkManually = false): CmpCategoryDef =>
  ({ id, label, purposes, signals, necessary, checkManually });

// CortIQ banner (public/consent-banner.js Consent Mode map) and the WP plugin banner use the same four categories.
const CORTIQ: readonly CmpCategoryDef[] = [
  cat('necessary', 'Necessary', [], ['security_storage'], true),
  cat('analytics', 'Analytics', STATS, ['analytics_storage']),
  cat('marketing', 'Marketing', ADS, AD_SIGNALS),
  cat('preferences', 'Preferences', [], PREF_SIGNALS),
];

export const DEFAULT_CATEGORIES: Record<CmpId, readonly CmpCategoryDef[]> = {
  cortiq: CORTIQ,
  cortiq_wp: CORTIQ,
  cookiebot: [
    cat('necessary', 'Necessary', [], [], true),
    cat('preferences', 'Preferences', [], PREF_SIGNALS),
    cat('statistics', 'Statistics', STATS, ['analytics_storage']),
    cat('marketing', 'Marketing', ADS, AD_SIGNALS),
  ],
  // OneTrust's Consent Mode mapping is set per site in OneTrust, so no default signals.
  onetrust: [
    cat('C0001', 'Strictly necessary', [], [], true),
    cat('C0002', 'Performance', ['statistics'], []),
    cat('C0003', 'Functional', [], []),
    cat('C0004', 'Targeting', ADS, []),
    cat('C0005', 'Social media', [], [], false, true),
  ],
};

const DEFAULT_NOTE = 'default mapping — not read from the site\'s configuration';
// Literal keyword map for custom group names (en + sv). A hit is a guess: always checked manually.
const NAME_KEYWORDS: [RegExp, { purposes: readonly Purpose[]; necessary: boolean }][] = [
  [/necessary|essential|strictly|nödvändig/i, { purposes: [], necessary: true }],
  [/target|advertis|marketing|marknadsföring|reklam/i, { purposes: ADS, necessary: false }],
  [/performance|analytic|statistic|statistik|analys/i, { purposes: ['statistics'], necessary: false }],
  [/functional|preference|funktion|inställning/i, { purposes: [], necessary: false }],
];
const byName = (name: string | undefined) => (name ? NAME_KEYWORDS.find(([re]) => re.test(name))?.[1] ?? null : null);
const samePurposes = (a: readonly Purpose[], b: readonly Purpose[]) => a.length === b.length && a.every((p) => b.includes(p));

/** Same parsing as consent-banner.js parseCategories; 'necessary' always exists. */
export function cortiqBannerConfig(dataCategories: string | null | undefined): CmpConfig {
  const known = ['analytics', 'marketing', 'preferences'];
  const picked = String(dataCategories || 'analytics').toLowerCase().split(',').map((s) => s.trim()).filter((s) => known.includes(s));
  return { categories: ['necessary', ...(picked.length ? picked : ['analytics'])].map((id) => ({ id })) };
}

/** Groups from a OneTrust domain JSON (DomainData.Groups[].OptanonGroupId / GroupName); null when it is not one. */
export function oneTrustConfig(domainJson: unknown): CmpConfig | null {
  const groups = (domainJson as { DomainData?: { Groups?: unknown } } | null)?.DomainData?.Groups;
  if (!Array.isArray(groups)) return null;
  const categories = groups
    .filter((g) => g && typeof g.OptanonGroupId === 'string')
    .map((g) => ({ id: g.OptanonGroupId as string, name: typeof g.GroupName === 'string' ? g.GroupName : undefined }));
  return { categories };
}

export function resolveCmpCategories(cmp: CmpId, config?: CmpConfig | null): ResolvedCategory[] {
  const defaults = DEFAULT_CATEGORIES[cmp];
  const wanted = config ? config.categories : defaults.map((d) => ({ id: d.id }));
  return wanted.map((c): ResolvedCategory => {
    const def = defaults.find((d) => d.id === c.id);
    const label = c.name ?? def?.label ?? c.id;
    if (c.purposes) {
      return { id: c.id, label, purposes: c.purposes, signals: c.signals ?? def?.signals ?? [], necessary: def?.necessary ?? false,
        checkManually: false, mapping: 'site_configuration', note: null };
    }
    if (def) {
      const named = byName(c.name);
      const disagrees = !!named && (named.necessary !== def.necessary || !samePurposes(named.purposes, def.purposes));
      return { ...def, label, checkManually: def.checkManually || disagrees, mapping: 'default_mapping',
        note: disagrees ? `${DEFAULT_NOTE}; the group name suggests other purposes — check manually` : DEFAULT_NOTE };
    }
    const named = byName(c.name);
    if (named) {
      return { id: c.id, label, purposes: named.purposes, signals: [], necessary: named.necessary, checkManually: true,
        mapping: 'group_name', note: 'mapped from the group name — check manually' };
    }
    return { id: c.id, label, purposes: [], signals: [], necessary: false, checkManually: true, mapping: 'unknown',
      note: 'unknown category — check manually' };
  });
}

export const BUNDLING_SOURCES = [
  { title: 'PTS: Kakor (cookies) — consent specific to each purpose; withdrawing as easy as giving', ref: 'https://pts.se/internet-och-telefoni/kakor-cookies/', checked: '2026-12-03' },
] as const;

/** §7.5: one choice that grants several purposes. A review prompt, never a verdict. */
export function bundledChoices(cats: readonly ResolvedCategory[]): { categoryId: string; purposes: readonly Purpose[]; text: string; sources: typeof BUNDLING_SOURCES }[] {
  return cats.filter((c) => !c.necessary && c.purposes.length > 1)
    .map((c) => ({ categoryId: c.id, purposes: c.purposes, text: 'Several purposes under one choice — needs review', sources: BUNDLING_SOURCES }));
}
