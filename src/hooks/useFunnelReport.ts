import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import type { FunnelReport } from '@/lib/funnelSteps';

/** A saved funnel's report for the global date range, read from funnel_daily by get_funnel_report. */
export function useFunnelReport(siteId: string | null, funnelId: string | null) {
  const { filters } = useDashboardFilters();
  const { from, to } = filters;
  return useQuery({
    queryKey: ['funnel-report', siteId, funnelId, from, to],
    queryFn: async (): Promise<FunnelReport> => {
      const { data, error } = await (supabase as any).rpc('get_funnel_report', {
        p_site_id: siteId, p_funnel_id: funnelId, p_from: from, p_to: to,
      });
      if (error) throw error;
      return data as FunnelReport;
    },
    enabled: !!siteId && !!funnelId,
  });
}
