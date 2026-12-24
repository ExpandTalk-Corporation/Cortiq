// get_page_funnel → what PageFunnelAnalyzer renders. null = not measured on this page or site, never 0.
import { percent } from './metrics.ts';

export interface PageFunnel {
  pageVisits: number;
  totalClicks: number | null;
  formStarts: number | null;
  formSubmissions: number | null;
  phoneClicks: number | null;
  emailClicks: number | null;
  /** Submissions / visits in percent; null when either side is missing. */
  conversionRate: number | null;
  /** Share of started forms that were not submitted, in percent. */
  dropoffRate: number | null;
}

const count = (v: unknown): number | null =>
  (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

export function toPageFunnel(raw: unknown): PageFunnel {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pageVisits = count(r.page_visits) ?? 0;
  const formStarts = count(r.form_starts);
  const formSubmissions = count(r.form_submissions);
  const completed = percent(formSubmissions, formStarts);
  return {
    pageVisits,
    totalClicks: count(r.total_clicks),
    formStarts,
    formSubmissions,
    phoneClicks: count(r.phone_clicks),
    emailClicks: count(r.email_clicks),
    conversionRate: percent(formSubmissions, pageVisits),
    dropoffRate: completed === null ? null : Math.max(0, 100 - completed),
  };
}
