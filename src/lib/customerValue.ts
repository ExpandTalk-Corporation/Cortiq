// Customer value tab: conversions per goal and an estimated value.
// Data: get_customer_value (20261225000002_customer_value.sql) + sites.avg_customer_value.
// No '@/' imports: the foundation tests import this file directly.
import { matchesGoal } from './goalMatching.ts';

export interface CustomerValueEvent {
  event_name: string;
  element_selector: string | null;
  conversions: number;
  valued_conversions: number;
  own_value_sum: number;
}

export interface CustomerValueData {
  conversions: number;
  converting_sessions: number;
  without_session: number;
  valued_conversions: number;
  own_value_sum: number;
  events: CustomerValueEvent[];
}

export interface CustomerValueSetting {
  amount: number | null;
  currency: string | null;
}

export interface GoalLike {
  id?: string;
  name: string;
  selector?: string;
}

export interface GoalValueRow {
  key: string;
  label: string;
  isGoal: boolean;
  conversions: number;
  valuedConversions: number;
  /** null when some conversions have no own value and no average customer value is set. */
  estimatedValue: number | null;
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function parseCustomerValue(raw: unknown): CustomerValueData {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const events = Array.isArray(r.events) ? r.events : [];
  return {
    conversions: num(r.conversions),
    converting_sessions: num(r.converting_sessions),
    without_session: num(r.without_session),
    valued_conversions: num(r.valued_conversions),
    own_value_sum: num(r.own_value_sum),
    events: events.map((e) => {
      const x = (e ?? {}) as Record<string, unknown>;
      return {
        event_name: typeof x.event_name === 'string' ? x.event_name : '',
        element_selector: typeof x.element_selector === 'string' ? x.element_selector : null,
        conversions: num(x.conversions),
        valued_conversions: num(x.valued_conversions),
        own_value_sum: num(x.own_value_sum),
      };
    }),
  };
}

/**
 * Estimated value: a conversion's own value when the event carries one, otherwise the average
 * customer value. null when some conversions have neither (no average value entered).
 */
export function estimateValue(
  counts: { conversions: number; valuedConversions: number; ownValueSum: number },
  avgValue: number | null,
): number | null {
  const unvalued = Math.max(0, counts.conversions - counts.valuedConversions);
  if (unvalued === 0) return counts.ownValueSum;
  if (avgValue == null) return null;
  return counts.ownValueSum + unvalued * avgValue;
}

/**
 * Conversions per configured goal. Each event group counts for the first goal it matches
 * (matchesGoal, same rule as goal health), so no conversion is counted twice; groups that match
 * no goal are listed by their event name.
 */
export function valuePerGoal(data: CustomerValueData, goals: GoalLike[], avgValue: number | null): GoalValueRow[] {
  type Sum = { conversions: number; valued: number; own: number };
  const empty = (): Sum => ({ conversions: 0, valued: 0, own: 0 });
  const byGoal = new Map<number, Sum>();
  const other = new Map<string, Sum>();
  const add = (s: Sum, e: CustomerValueEvent): Sum => ({
    conversions: s.conversions + e.conversions,
    valued: s.valued + e.valued_conversions,
    own: s.own + e.own_value_sum,
  });
  for (const e of data.events) {
    const i = goals.findIndex((g) => matchesGoal(e, g));
    if (i >= 0) byGoal.set(i, add(byGoal.get(i) ?? empty(), e));
    else other.set(e.event_name, add(other.get(e.event_name) ?? empty(), e));
  }
  const row = (key: string, label: string, isGoal: boolean, c: Sum): GoalValueRow => ({
    key, label, isGoal,
    conversions: c.conversions,
    valuedConversions: c.valued,
    estimatedValue: estimateValue({ conversions: c.conversions, valuedConversions: c.valued, ownValueSum: c.own }, avgValue),
  });
  const goalRows = goals.map((g, i) =>
    row(`goal:${g.id ?? i}`, g.name, true, byGoal.get(i) ?? empty()));
  const otherRows = [...other.entries()]
    .sort((a, b) => b[1].conversions - a[1].conversions || a[0].localeCompare(b[0]))
    .map(([name, c]) => row(`event:${name}`, name || '(unnamed event)', false, c));
  return [...goalRows.sort((a, b) => b.conversions - a.conversions), ...otherRows];
}

/** Parses the amount typed into the tab. '' clears the setting; anything else invalid → undefined. */
export function parseAmountInput(input: string): number | null | undefined {
  const t = input.trim().replace(/\s/g, '').replace(',', '.');
  if (t === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 0 && n < 1e9 ? n : undefined;
}

export const CURRENCIES = ['SEK', 'EUR', 'USD', 'GBP', 'NOK', 'DKK', 'CHF'] as const;

export function isCurrencyCode(c: string): boolean {
  return /^[A-Z]{3}$/.test(c);
}

export function formatMoney(amount: number, currency: string | null): string {
  if (!currency) return amount.toLocaleString('en-US', { maximumFractionDigits: 0 });
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${amount.toLocaleString('en-US', { maximumFractionDigits: 0 })} ${currency}`;
  }
}
