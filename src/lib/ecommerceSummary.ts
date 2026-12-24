// get_ecommerce_summary → what EcommerceTab renders. Amounts are per currency; null = not measured.
export interface CurrencyAmount { currency: string | null; revenue: number }
export interface EcommerceSummary {
  byCurrency: (CurrencyAmount & { purchases: number; avgOrderValue: number | null })[];
  purchases: number;
  /** Visits that viewed a product and bought, of the visits that viewed one, in percent. */
  conversionRate: number | null;
  productViews: number;
  addToCarts: number;
  checkouts: number;
  topProducts: {
    id: string; name: string | null; category: string | null;
    views: number; addToCarts: number; purchases: number; byCurrency: CurrencyAmount[];
  }[];
}

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const orNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function parseEcommerceSummary(raw: unknown): EcommerceSummary {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    byCurrency: list(r.by_currency).map((c) => ({
      currency: c.currency ?? null, purchases: num(c.purchases), revenue: num(c.revenue), avgOrderValue: orNull(c.avg_order_value),
    })),
    purchases: num(r.purchases),
    conversionRate: orNull(r.conversion_rate),
    productViews: num(r.product_views),
    addToCarts: num(r.add_to_carts),
    checkouts: num(r.checkouts),
    topProducts: list(r.top_products).map((p) => ({
      id: String(p.id), name: p.name ?? null, category: p.category ?? null,
      views: num(p.views), addToCarts: num(p.add_to_carts), purchases: num(p.purchases),
      byCurrency: list(p.by_currency).map((c) => ({ currency: c.currency ?? null, revenue: num(c.revenue) })),
    })),
  };
}

export function formatAmount(amount: number, currency: string | null): string {
  if (!currency) return `${amount.toLocaleString('en')} (currency not set)`;
  try {
    return amount.toLocaleString('en', { style: 'currency', currency });
  } catch {
    return `${amount.toLocaleString('en')} ${currency}`;
  }
}
