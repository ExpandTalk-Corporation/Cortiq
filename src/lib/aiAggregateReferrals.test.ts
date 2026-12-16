import { describe, it, expect } from 'vitest';
import { parseAiAggregateReferrals } from './aiAggregateReferrals';

describe('parseAiAggregateReferrals', () => {
  it('maps rows, sums totals and folds unknown platforms into other', () => {
    const r = parseAiAggregateReferrals({
      enabled: true,
      platforms: [
        { platform: 'chatgpt', visits: 95, visitors: 80, engaged_visits: 18, conversions: 2 },
        { platform: 'copilot', visits: '3', visitors: 3, engaged_visits: 1, conversions: 0 },
      ],
      daily: [{ day: '2026-12-01', visits: 4 }],
    });
    expect(r.enabled).toBe(true);
    expect(r.platforms.map((p) => p.platform)).toEqual(['chatgpt', 'other']);
    expect(r.totals).toEqual({ visits: 98, engagedVisits: 19, conversions: 2 });
    expect(r.daily).toEqual([{ day: '2026-12-01', visits: 4 }]);
  });

  it('treats a missing or disabled payload as empty', () => {
    const r = parseAiAggregateReferrals(null);
    expect(r.enabled).toBe(false);
    expect(r.platforms).toEqual([]);
    expect(r.totals.visits).toBe(0);
  });
});
