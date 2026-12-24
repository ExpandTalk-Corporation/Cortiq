import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { previousPeriod, type QualityPeriod } from '@/lib/dataQuality';
import type { SeriesKey } from '../../supabase/functions/_shared/measurement-intel/series.ts';

/** Days without measurement in from–to and in the equally long period before it. */
export function useDataQuality(siteId: string, from: string, to: string, series: SeriesKey[], enabled = true) {
  return useQuery({
    queryKey: ['data-quality', siteId, from, to, series],
    enabled: enabled && !!siteId,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<QualityPeriod[]> => {
      const { data, error } = await supabase.rpc('get_data_quality', {
        p_site_id: siteId, p_from: previousPeriod(from, to).from, p_to: to, p_series: series,
      });
      if (error) throw error;
      return data ?? [];
    },
  });
}
