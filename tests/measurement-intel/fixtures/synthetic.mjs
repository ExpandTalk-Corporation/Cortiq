// Synthetic Measurement Intelligence dataset for CI (spec §14.1): deterministic, no real site. A weekday pattern,
// Poisson-like noise, one form, one goal, server hits, a few filtered bot hits; aggregate visits not measured.
import { addDays } from '../../../supabase/functions/_shared/site-time.ts';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function syntheticSite({ days = 200, start = '2026-01-05', seed = 7 } = {}) {
  const r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const noisy = (mean) => Math.max(0, Math.round(mean + Math.sqrt(mean) * gauss()));
  const series = {};
  const put = (key, point) => (series[key] ??= []).push(point);
  const measured = (day, value, denominator = null) => ({ day, value, denominator, coverage: 'measured' });
  const botDays = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    const weekend = i % 7 >= 5;   // start is a Monday
    const sessions = noisy(weekend ? 250 : 400);
    const choices = noisy(weekend ? 190 : 300);
    const accepts = Math.round(choices * 0.6);
    const starts = noisy(weekend ? 25 : 40);
    const completions = Math.min(starts, noisy(weekend ? 8 : 12));
    const conversions = noisy(weekend ? 10 : 15);
    put('sessions||', measured(day, sessions));
    put('page_views||', measured(day, noisy(sessions * 2.5)));
    put('aggregate_visits||', { day, value: null, denominator: null, coverage: 'not_measured' });
    put('consent_choices||', measured(day, choices));
    put('analytics_accept_rate||', measured(day, accepts, choices));
    put('form_starts|f1|', measured(day, starts));
    put('form_completions|f1|', measured(day, completions));
    put('form_completion_rate|f1|', measured(day, completions, starts));
    put('goal_conversions||', measured(day, conversions));
    put('goal_conversions||g1', measured(day, conversions));
    put('server_hits||', measured(day, noisy(80)));
    botDays.push({ day, hits: noisy(5) });
  }
  return {
    version: 1, from: start, to: addDays(start, days - 1),
    site: { timezone: 'UTC', goal_ids: ['g1'] },
    forms: ['f1'], series, changes: [], alerts: [], botDays,
  };
}
