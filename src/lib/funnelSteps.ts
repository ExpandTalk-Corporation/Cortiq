// Funnel step definitions on the client: validation mirrors public.funnel_steps_valid (migration 20261218000002),
// so the editor explains a problem before the CHECK constraint refuses the save. Plus the tab's copy.
// No '@/' imports: tests/foundation/funnels-ui.test.mjs imports this file directly.

export type FunnelMatch = {
  event_name?: string;
  page_path?: string;
  path_match?: 'exact' | 'prefix';
  props?: Record<string, string | number | boolean>;
};
export type FunnelStep = { name: string; match: FunnelMatch };

/** rate is a fraction 0–1, or null when there is nothing to divide by (no visits / no banner answers). */
export type FunnelCoverage =
  | { kind: 'exact'; consented_visits: number; all_visits: number; rate: number | null }
  | { kind: 'estimate'; answers: number; rate: number | null }
  | null;

export type FunnelReportStep = {
  index: number;
  name: string;
  visits: number;
  /** Fraction 0–1; null on step 1. */
  conversion_from_previous: number | null;
  conversion_from_first: number;
  /** Visits lost since the previous step; null on step 1. */
  drop_off: number | null;
};

export type FunnelReport = {
  funnel_id: string | null;
  name: string | null;
  from: string;
  to: string;
  steps: FunnelReportStep[];
  page_scope_visits: number;
  coverage: FunnelCoverage;
  backfill_pending: boolean;
  exploration: boolean;
};

const KEY_RE = /^[a-z0-9_]{1,40}$/;
export const MAX_EXPLORE_DAYS = 31;

export const FUNNEL_COPY = {
  subtitle: 'Of the visits with consent that did step 1, how many went on to each next step within the same visit.',
  empty: 'No funnels yet. Add the steps a visitor takes, for example a product page, add to cart and purchase.',
  noData: 'No visits with consent reached step 1 in this period.',
  backfill: 'This funnel is new or was just edited. Earlier days are filled in tonight; today and yesterday are already counted.',
  prefixHint: 'Paths with IDs or emails are stored with :id in their place (for example /order/:id). Use "starts with" to match them.',
  exploreClipped: 'Exploration covers at most 31 days, so it shows the last 31 days of the selected period.',
} as const;

export function newStep(): FunnelStep {
  return { name: '', match: { event_name: 'page_view', path_match: 'exact' } };
}

/**
 * Mirrors public.funnel_clean_path (controller ruling F5): drop ?query and #fragment, drop trailing slashes
 * unless the path is exactly "/". Case is kept and segments are never masked to :id.
 */
export function cleanStepPath(path: string): string {
  const s = path.split('#')[0].split('?')[0];
  if (s.length <= 1) return s;
  return s.replace(/\/+$/, '') || '/';
}

/** The steps with every match.page_path cleaned as funnels_guard does on save. Does not mutate the input. */
export function cleanSteps(steps: FunnelStep[]): FunnelStep[] {
  return steps.map((s) =>
    typeof s.match?.page_path === 'string'
      ? { ...s, match: { ...s.match, page_path: cleanStepPath(s.match.page_path) } }
      : s,
  );
}

/** The first problem with the steps as a sentence, or null when funnel_steps_valid would accept them. */
export function validateSteps(steps: FunnelStep[]): string | null {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 10) return 'A funnel needs 2–10 steps.';
  for (const [i, s] of steps.entries()) {
    const n = i + 1;
    const name = typeof s?.name === 'string' ? s.name.trim() : '';
    if (name.length < 1 || name.length > 80) return `Step ${n} needs a name (up to 80 characters).`;
    const m = s.match ?? {};
    if (m.event_name === undefined && m.page_path === undefined) return `Step ${n} needs an event or a page.`;
    if (m.event_name !== undefined && !KEY_RE.test(m.event_name)) {
      return `Step ${n}: the event name may only use a–z, 0–9 and _ (up to 40 characters).`;
    }
    if (m.page_path !== undefined && (!m.page_path.startsWith('/') || m.page_path.length > 512)) {
      return `Step ${n}: the page path must start with / (up to 512 characters).`;
    }
    if (m.path_match !== undefined && m.path_match !== 'exact' && m.path_match !== 'prefix') {
      return `Step ${n}: the page match must be "is" or "starts with".`;
    }
    for (const [k, v] of Object.entries(m.props ?? {})) {
      if (!KEY_RE.test(k)) return `Step ${n}: the property name "${k}" may only use a–z, 0–9 and _.`;
      if (!['string', 'number', 'boolean'].includes(typeof v)) {
        return `Step ${n}: the value of "${k}" must be text, a number or true/false.`;
      }
    }
  }
  return null;
}

const DAY = 86_400_000;
const toDay = (d: string) => Date.parse(`${d}T00:00:00Z`);
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** explore_funnel accepts at most 31 days: keep the last 31 days of the selected range. */
export function exploreRange(from: string, to: string): { from: string; to: string; clipped: boolean } {
  const days = (toDay(to) - toDay(from)) / DAY + 1;
  if (days <= MAX_EXPLORE_DAYS) return { from, to, clipped: false };
  return { from: fmt(toDay(to) - (MAX_EXPLORE_DAYS - 1) * DAY), to, clipped: true };
}

export function percent(x: number | null): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '–';
  return `${(x * 100).toFixed(1)}%`;
}

const hasRate = (r: number | null | undefined): r is number => typeof r === 'number' && Number.isFinite(r);

/** How much of the traffic the funnel sees. The acceptance-rate fallback is always labelled "estimate". */
export function coverageText(c: FunnelCoverage): string | null {
  if (!c) return null;
  if (c.kind === 'exact') {
    if (!hasRate(c.rate)) return 'Coverage: no data, there were no visits in this period.';
    return `Covers ${Math.round(c.rate * 100)}% of all visits (${c.consented_visits} of ${c.all_visits} visits had consent).`;
  }
  if (!hasRate(c.rate)) {
    return "Coverage: no data for an estimate, the banner got no answers in this period.";
  }
  return `Covers about ${Math.round(c.rate * 100)}% of visits (estimate from the banner's acceptance rate, ${c.answers} answers).`;
}

export function pageScopeText(n: number): string | null {
  if (!n) return null;
  return n === 1
    ? '1 visit was measured per page view and is not included.'
    : `${n} visits were measured per page view and are not included.`;
}
