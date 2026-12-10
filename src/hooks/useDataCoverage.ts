// src/hooks/useDataCoverage.ts
// Days with page views in the selected range, and the gaps between them (get_data_coverage).
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toDataCoverage } from '@/lib/dataCoverage';

export function useDataCoverage(siteId: string, from: string, to: string) {
  return useQuery({
    queryKey: ['data-coverage', siteId, from, to],
    enabled: !!siteId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_data_coverage', { p_site_id: siteId, p_from: from, p_to: to });
      if (error) throw error;
      // jsonb RPC: the shape is defined by get_data_coverage.
      return toDataCoverage(data as unknown as Parameters<typeof toDataCoverage>[0]);
    },
  });
}
