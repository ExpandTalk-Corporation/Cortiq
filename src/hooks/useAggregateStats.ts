import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toAggregateSummary, type AggregateSummary } from '@/lib/aggregateStats';

// get_aggregate_summary is newer than the generated Supabase types.
const rpc = supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

/** Consent-free aggregate totals for an inclusive 'YYYY-MM-DD' range. */
export function useAggregateStats(siteId: string, from: string, to: string, enabled: boolean) {
  return useQuery({
    queryKey: ['aggregate-stats', siteId, from, to],
    enabled: enabled && !!siteId,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<AggregateSummary> => {
      const { data, error } = await rpc.call(supabase, 'get_aggregate_summary', { p_site_id: siteId, p_from: from, p_to: to });
      if (error) throw new Error(error.message);
      return toAggregateSummary(data);
    },
  });
}

/**
 * Latest day (the site's report day; UTC before 20261231200014) with any aggregate page view for the site ('YYYY-MM-DD'), or null if it has never
 * counted one. Separates "never worked" (snippet without the beacon) from "stopped" or "quiet period".
 */
export function useLastAggregateDay(siteId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['aggregate-last-day', siteId],
    enabled: enabled && !!siteId,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<string | null> => {
      // aggregate_pages_daily is newer than the generated Supabase types; owner-read RLS applies.
      const { data, error } = await supabase.from('aggregate_pages_daily')
        .select('day').eq('site_id', siteId).order('day', { ascending: false }).limit(1).maybeSingle();
      if (error) throw new Error(error.message);
      return (data?.day as string | undefined) ?? null;
    },
  });
}
