// AI tab: AI-assistant referrals from aggregate measurement (get_ai_referrals_aggregate).
// Daily totals without cookies or visitor IDs; no pages or sessions per visit.

export type AiReferralPlatform = 'chatgpt' | 'perplexity' | 'claude' | 'gemini' | 'other';

export interface AiAggregatePlatformRow {
  platform: AiReferralPlatform;
  visits: number;
  visitors: number;
  engagedVisits: number;
  conversions: number;
}

export interface AiAggregateReferrals {
  /** false when aggregate measurement is off for the site. */
  enabled: boolean;
  platforms: AiAggregatePlatformRow[];
  daily: { day: string; visits: number }[];
  totals: { visits: number; engagedVisits: number; conversions: number };
}

export const AI_REFERRAL_PLATFORM_LABEL: Record<AiReferralPlatform, string> = {
  chatgpt: 'ChatGPT', perplexity: 'Perplexity', claude: 'Claude', gemini: 'Gemini', other: 'Other AI assistant',
};

const PLATFORMS = new Set<AiReferralPlatform>(['chatgpt', 'perplexity', 'claude', 'gemini', 'other']);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Normalises the RPC payload; unknown platforms become 'other'. */
export function parseAiAggregateReferrals(raw: unknown): AiAggregateReferrals {
  const r = (raw ?? {}) as Record<string, any>;
  const platforms = arr(r.platforms).map((p) => ({
    platform: PLATFORMS.has(p.platform) ? (p.platform as AiReferralPlatform) : ('other' as const),
    visits: num(p.visits), visitors: num(p.visitors), engagedVisits: num(p.engaged_visits), conversions: num(p.conversions),
  }));
  return {
    enabled: r.enabled === true,
    platforms,
    daily: arr(r.daily).map((d) => ({ day: String(d.day), visits: num(d.visits) })),
    totals: platforms.reduce(
      (t, p) => ({ visits: t.visits + p.visits, engagedVisits: t.engagedVisits + p.engagedVisits, conversions: t.conversions + p.conversions }),
      { visits: 0, engagedVisits: 0, conversions: 0 },
    ),
  };
}
