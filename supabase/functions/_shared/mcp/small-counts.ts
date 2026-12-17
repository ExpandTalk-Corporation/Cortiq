// Small-count suppression for MCP output (spec §5.5, decided 2026-12-14 before the first external site).
// Applied by the pipeline to every tool result, after the handler and before the audit row. A group (page, source,
// device, form, day, ...) counted from fewer than SMALL_COUNT_MIN sessions or events is left out of a list, or shown
// as SMALL_COUNT_LABEL where it is a single figure; averages and rates of such a group become null. Totals that sit
// next to a list are recomputed from the rows that are shown, so a hidden row cannot be read back as total − shown.
// Training and citation crawlers are not people: their bot rows are never suppressed. One rule per catalog tool;
// tests/foundation/mcp-small-counts.test.mjs fails when a tool has none.

export const SMALL_COUNT_MIN = 5;
export const SMALL_COUNT_LABEL = '<5';
export const SMALL_COUNT_NOTE =
  `Groups counted from fewer than ${SMALL_COUNT_MIN} sessions or events are left out (suppressed_groups) or shown as "${SMALL_COUNT_LABEL}".`;

type Row = Record<string, unknown>;
type Result = Record<string, unknown>;
type Rule = (r: Result) => Result;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const small = (v: unknown): boolean => { const n = num(v); return n > 0 && n < SMALL_COUNT_MIN; };
const label = (v: unknown): unknown => (small(v) ? SMALL_COUNT_LABEL : v);

/** Keeps rows whose `base` count is 0 or ≥ SMALL_COUNT_MIN (or that `keep` exempts); counts the rest. */
function rows(r: Result, list: string, base: string, keep: (row: Row) => boolean = () => false): { r: Result; shown: Row[] } {
  const all = Array.isArray(r[list]) ? (r[list] as Row[]) : [];
  const shown = all.filter((row) => keep(row) || !small(row[base]));
  const out: Result = { ...r, [list]: shown, suppressed_groups: all.length - shown.length };
  if (all.length > shown.length) out.privacy_note = SMALL_COUNT_NOTE;
  return { r: out, shown };
}

const list = (name: string, base: string): Rule => (r) => rows(r, name, base).r;
const sum = (rs: Row[], key: string) => rs.reduce((s, x) => s + num(x[key]), 0);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

function summary(r: Result): Result {
  if (!small(r.total_sessions)) return { ...r, total_pageviews: label(r.total_pageviews) };
  return { ...r, total_sessions: SMALL_COUNT_LABEL, unique_visitors: SMALL_COUNT_LABEL,
    total_pageviews: label(r.total_pageviews), avg_session_duration_seconds: null, bounce_rate_pct: null,
    privacy_note: SMALL_COUNT_NOTE };
}

function daily(r: Result): Result {
  const days = Array.isArray(r.daily_visitors) ? (r.daily_visitors as Row[]) : [];
  const any = days.some((d) => small(d.sessions));
  const out: Result = { ...r, daily_visitors: days.map((d) => ({ ...d, sessions: label(d.sessions) })) };
  if (any) out.privacy_note = SMALL_COUNT_NOTE;
  return out;
}

function bounce(r: Result): Result {
  if (!small(r.total_sessions)) return r;
  return { ...r, total_sessions: SMALL_COUNT_LABEL, bounces: null, bounce_rate_pct: null, privacy_note: SMALL_COUNT_NOTE };
}

function byDevice(r: Result): Result {
  const { r: out, shown } = rows(r, 'by_device', 'sessions');
  const total = sum(shown, 'sessions');
  // Share of the shown sessions: a share of the full total would give the hidden rows away as 100 − Σ shown.
  return { ...out, by_device: shown.map((d) => ({ ...d, pct_of_total: pct(num(d.sessions), total) })) };
}

function withTotal(name: string, base: string, totalKey: string): Rule {
  return (r) => {
    const { r: out, shown } = rows(r, name, base);
    return { ...out, [totalKey]: sum(shown, base) };
  };
}

// Training and citation crawlers are infrastructure, not people; agentic fetches act for a person.
const PERSONLESS_BOTS = new Set(['training', 'citation']);

function journey(r: Result): Result {
  const steps = Array.isArray(r.ai_journey) ? (r.ai_journey as Row[]) : [];
  if (steps.length === 0 || 'ai_visits' in steps[0]) return rows(r, 'ai_journey', 'ai_visits').r;
  // Session-level fallback (journey table missing): one row per agent session. Grouped here, so no single session
  // is returned, and groups under the threshold are left out like any other.
  const groups = new Map<string, Row>();
  for (const s of steps) {
    const key = JSON.stringify([s.bot_name ?? null, s.bot_type ?? null, s.conversion_page ?? null]);
    const g = groups.get(key) ?? { bot_name: s.bot_name ?? null, bot_type: s.bot_type ?? null, conversion_page: s.conversion_page ?? null, sessions: 0 };
    g.sessions = num(g.sessions) + 1;
    groups.set(key, g);
  }
  return rows({ ...r, ai_journey: [...groups.values()].sort((a, b) => num(b.sessions) - num(a.sessions)) }, 'ai_journey', 'sessions').r;
}

function aiVsHuman(r: Result): Result {
  const c = (r.comparison ?? {}) as Record<string, Row>;
  const ai = c.ai_agents ?? {};
  const all = c.all_visitors ?? {};
  const allSmall = small(all.sessions);
  const any = small(ai.sessions) || allSmall;
  const out: Result = { ...r, comparison: {
    ...c,
    ai_agents: { ...ai, sessions: label(ai.sessions) },
    all_visitors: allSmall
      ? { ...all, sessions: SMALL_COUNT_LABEL, avg_duration_seconds: null, bounce_rate_pct: null, avg_pages_per_session: null }
      : all,
  } };
  if (any) out.privacy_note = SMALL_COUNT_NOTE;
  return out;
}

/** Funnel steps keep their order: a step from 1–4 visits shows "<5", and every rate or drop-off that uses it is null. */
function funnel(r: Result): Result {
  if (!Array.isArray(r.steps)) return r;
  const steps = r.steps as Row[];
  const first = steps[0]?.visits;
  let any = false;
  const shown = steps.map((s, i) => {
    const prev = i === 0 ? undefined : steps[i - 1].visits;
    const hide = small(s.visits) || small(prev) || small(first);
    if (!hide) return s;
    any = true;
    return { ...s, visits: label(s.visits), conversion_from_previous: null,
      conversion_from_first: null, drop_off: null };
  });
  const out: Result = { ...r, steps: shown, page_scope_visits: label(r.page_scope_visits) };
  if (any || small(r.page_scope_visits)) out.privacy_note = SMALL_COUNT_NOTE;
  return out;
}

const none: Rule = (r) => r;

export const SMALL_COUNT_RULES: Readonly<Record<string, Rule>> = Object.freeze({
  cortiq_list_sites: none,                       // the key's own site, no visitor counts
  cortiq_describe_schema: none,                  // tool list and platform names, no counts
  cortiq_sessions_summary: summary,
  cortiq_daily_visitors: daily,
  cortiq_bounce_rate: bounce,
  cortiq_top_pages: list('pages', 'unique_sessions'),
  cortiq_top_sources: list('sources', 'unique_visitors'),
  cortiq_top_entry_pages: list('entry_pages', 'sessions'),
  cortiq_top_exit_pages: list('exit_pages', 'exit_sessions'),
  cortiq_pageviews_by_device: byDevice,
  cortiq_avg_engagement_time: list('engagement', 'pageviews'),
  cortiq_click_counts: withTotal('elements', 'clicks', 'total_clicks'),
  cortiq_heatmap_grid: withTotal('grid', 'clicks', 'total_clicks'),
  cortiq_top_rage_clicks: list('rage_clicks', 'incident_count'),
  cortiq_top_outbound: list('outbound', 'clicks'),
  cortiq_web_vitals: list('vitals', 'sample_count'),
  cortiq_form_analytics: list('forms', 'starts'),
  cortiq_funnel_completion: funnel,            // list call has names only; report steps keep their order
  cortiq_ai_agent_traffic: list('ai_traffic', 'sessions'),
  cortiq_ai_bot_analysis: (r) => rows(r, 'bots', 'requests', (b) => PERSONLESS_BOTS.has(String(b.category))).r,
  cortiq_ai_agent_journey: journey,
  cortiq_ai_vs_human: aiVsHuman,
});

/** The tool's rule applied to its result. A tool without a rule throws (the pipeline answers tool_failed) rather
 *  than return unsuppressed data; the test keeps every catalog tool covered. */
export function suppressSmallCounts(tool: string, result: unknown): unknown {
  const rule = Object.hasOwn(SMALL_COUNT_RULES, tool) ? SMALL_COUNT_RULES[tool] : null;
  if (!rule) throw new Error(`no small-count rule for ${tool}`);
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  return rule(result as Result);
}
