import { describe, expect, it } from 'vitest';
import { formatAmount, parseEcommerceSummary } from './ecommerceSummary';

describe('e-commerce summary', () => {
  it('keeps currencies apart and a missing rate as null', () => {
    const s = parseEcommerceSummary({ purchases: 2, conversion_rate: null, by_currency: [
      { currency: 'SEK', purchases: 1, revenue: 250, avg_order_value: 250 }, { currency: 'EUR', purchases: 1, revenue: 40, avg_order_value: 40 },
    ] });
    expect(s.conversionRate).toBeNull();
    expect(s.byCurrency.map((c) => [c.currency, c.revenue])).toEqual([['SEK', 250], ['EUR', 40]]);
    expect(s).not.toHaveProperty('totalRevenue');
  });
  it('writes the amount in its own currency, and says when it is unknown', () => {
    expect(formatAmount(40, 'EUR')).toBe('€40.00');
    expect(formatAmount(7, null)).toBe('7 (currency not set)');
  });
});
