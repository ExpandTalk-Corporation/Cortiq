import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { parseEcommerceSummary, type EcommerceSummary } from '@/lib/ecommerceSummary';

/** Ecommerce totals for the global date filter, counted in the database (get_ecommerce_summary): no 1000-row cap. */
export function useEcommerceSummary(siteId: string | null) {
  const { filters, timeZone } = useDashboardFilters();
  return useQuery({
    queryKey: ['ecommerce-summary', siteId, filters.from, filters.to, timeZone],
    queryFn: async (): Promise<EcommerceSummary> => {
      // Newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any).rpc('get_ecommerce_summary', {
        p_site_id: siteId, p_from: filters.from, p_to: filters.to,
      });
      if (error) throw error;
      return parseEcommerceSummary(data);
    },
    enabled: !!siteId,
  });
}
