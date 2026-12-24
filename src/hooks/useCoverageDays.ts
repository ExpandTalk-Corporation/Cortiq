import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { summarizeCoverage, type CoverageSummary } from '@/lib/coverageDays';
import { addDays, todayInZone } from '@/lib/siteTime';
import { SERIES, type SeriesKey, type SeriesPoint } from '../../supabase/functions/_shared/measurement-intel/series.ts';

export const COVERAGE_SERIES: SeriesKey[] = ['sessions', 'page_views', 'aggregate_visits', 'consent_choices'];
export const COVERAGE_DAYS = 28;

export interface SeriesCoverage { key: SeriesKey; label: string; summary: CoverageSummary }

/** Coverage per site day for the site's main signals, the last 28 closed days. */
export function useCoverageDays(siteId: string, timeZone: string) {
  return useQuery({
    queryKey: ['coverage-days', siteId, timeZone],
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<SeriesCoverage[]> => {
      const to = addDays(todayInZone(timeZone), -1);
      const from = addDays(to, 1 - COVERAGE_DAYS);
      return Promise.all(COVERAGE_SERIES.map(async (key) => {
        const { data, error } = await supabase.rpc('get_measurement_series', { p_site_id: siteId, p_series: key, p_from: from, p_to: to });
        if (error) throw error;
        return { key, label: SERIES[key].label, summary: summarizeCoverage((data ?? []) as SeriesPoint[]) };
      }));
    },
  });
}
