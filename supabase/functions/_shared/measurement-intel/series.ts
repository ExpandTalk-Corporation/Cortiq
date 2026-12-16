// Measurement Intelligence series catalogue (spec 2026-12-16-measurement-intelligence-design.md §7.1, §8.1).
// get_measurement_series() accepts exactly SERIES_KEYS and grades coverage by `collector`; site_changes emits only
// settings in CHANGE_SERIES (tests/foundation/measurement-series.test.mjs, site-change-log.test.mjs). No imports.
//
// modes: 'full' and 'aggregate' are enforced in SQL (sites.tracking_mode, sites.aggregate_measurement). 'banner' and
// 'adapter' have no site flag; there the series' own first data marks where measuring starts.

export type SeriesKey = 'sessions' | 'page_views' | 'aggregate_visits' | 'consent_choices' | 'analytics_accept_rate'
  | 'form_starts' | 'form_completions' | 'form_completion_rate' | 'goal_conversions' | 'server_hits';
/** Which piece of CortIQ writes the series (§7.2): coverage asks whether THAT collector was alive. */
export type Collector = 'tracker' | 'aggregate_beacon' | 'banner' | 'server_adapter' | 'import';
export type SeriesMode = 'full' | 'cookieless' | 'aggregate' | 'banner' | 'adapter';
export interface SeriesDef {
  label: string;
  source: string;
  collector: Collector;
  modes: SeriesMode[];
  rate: boolean;                           // binomial: value = numerator, denominator = denominator
  subject: 'form_id' | 'goal_id' | null;   // optional p_subject key; null = whole site
}

export const SERIES: Record<SeriesKey, SeriesDef> = {
  sessions: { label: 'Sessions', source: 'tracking_sessions', collector: 'tracker', modes: ['full', 'cookieless'], rate: false, subject: null },
  page_views: { label: 'Page views', source: 'page_views', collector: 'tracker', modes: ['full', 'cookieless'], rate: false, subject: null },
  aggregate_visits: { label: 'Visits (aggregate)', source: 'aggregate_sources_daily', collector: 'aggregate_beacon', modes: ['aggregate'], rate: false, subject: null },
  consent_choices: { label: 'Consent choices', source: 'cookie_consents', collector: 'banner', modes: ['banner'], rate: false, subject: null },
  analytics_accept_rate: { label: 'Analytics acceptance', source: 'cookie_consents', collector: 'banner', modes: ['banner'], rate: true, subject: null },
  form_starts: { label: 'Form starts', source: 'form_sessions', collector: 'tracker', modes: ['full'], rate: false, subject: 'form_id' },
  form_completions: { label: 'Form completions', source: 'form_sessions', collector: 'tracker', modes: ['full'], rate: false, subject: 'form_id' },
  form_completion_rate: { label: 'Form completion rate', source: 'form_sessions', collector: 'tracker', modes: ['full'], rate: true, subject: 'form_id' },
  goal_conversions: { label: 'Goal conversions', source: 'conversion_events', collector: 'tracker', modes: ['full'], rate: false, subject: 'goal_id' },
  server_hits: { label: 'Server-side hits', source: 'ai_bot_traffic', collector: 'server_adapter', modes: ['adapter'], rate: false, subject: null },
};
export const SERIES_KEYS = Object.keys(SERIES) as SeriesKey[];

export type Coverage = 'measured' | 'not_measured' | 'unknown';
/** One row of get_measurement_series(). value and denominator are null unless coverage is 'measured'. */
export interface SeriesPoint { day: string; value: number | null; denominator: number | null; coverage: Coverage }

const CONSENT: SeriesKey[] = ['consent_choices', 'analytics_accept_rate', 'sessions', 'page_views', 'form_starts',
  'form_completions', 'form_completion_rate'];

/** Which series a change in site_changes.setting can move (§8.1). [] = recorded, never a cause. */
export const CHANGE_SERIES: Record<string, SeriesKey[] | 'all'> = {
  conversion_goals: ['goal_conversions'],
  tracking_mode: CONSENT,
  consent_setup: CONSENT,
  consent_cmp: CONSENT,
  banner_language: CONSENT,
  cookie_consent_enabled: CONSENT,
  support_gpc: CONSENT,
  cookiefree_mode: CONSENT,
  cookiefree_method: CONSENT,
  jurisdiction_tighten: CONSENT,
  legal_profile: CONSENT,
  policy_confirmation: CONSENT,
  aggregate_measurement: ['aggregate_visits'],
  timezone: 'all',
  snippet_version: 'all',
  is_active: 'all',
  session_timeout_minutes: ['sessions'],
  server_logs: ['server_hits'],
  anonymize_ip: [],
  data_retention_days: [],
  heatmap_tracking_enabled: [],
  click_to_load_enabled: [],
  ga_property_id: [],
  ga4: [],
  reported_channel: [],
};

/** Settings whose change is material (§5.4): the diagnosis may name them as a cause and the card always shows them. */
export const MATERIAL_SETTINGS = ['tracking_mode', 'aggregate_measurement', 'consent_setup', 'consent_cmp',
  'cookie_consent_enabled', 'cookiefree_mode', 'cookiefree_method', 'timezone', 'session_timeout_minutes',
  'conversion_goals'] as const;

export function seriesForChange(setting: string): SeriesKey[] {
  const v = Object.hasOwn(CHANGE_SERIES, setting) ? CHANGE_SERIES[setting] : [];
  return v === 'all' ? [...SERIES_KEYS] : [...v];
}
