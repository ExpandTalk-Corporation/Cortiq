import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { parseAiAggregateReferrals, type AiAggregateReferrals } from '@/lib/aiAggregateReferrals';

/** Global date range only: aggregate rows carry no page per visit, so URL and segment filters do not apply. */
export function useAiAggregateReferrals(siteId: string, enabled = true) {
  const { filters } = useDashboardFilters();
  const p_from = filters.from;
  const p_to = filters.to;
  return useQuery({
    queryKey: ['ai-referrals-aggregate', siteId, p_from, p_to],
    queryFn: async (): Promise<AiAggregateReferrals> => {
      // Newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any).rpc('get_ai_referrals_aggregate', { p_site_id: siteId, p_from, p_to });
      if (error) throw error;
      return parseAiAggregateReferrals(data);
    },
    enabled: !!siteId && enabled,
  });
}
