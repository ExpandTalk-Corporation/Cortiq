import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useMeasurementHealth } from '@/hooks/useMeasurementHealth';
import { setupMode } from '@/lib/setupMode';

/** Whether the site has ever recorded a page view or an aggregate day: one `limit 1` read each. */
function useEverHadData(siteId?: string) {
  return useQuery({
    queryKey: ['setup-ever-had-data', siteId],
    enabled: !!siteId,
    queryFn: async (): Promise<boolean> => {
      const [pv, agg] = await Promise.all([
        supabase.from('page_views').select('id').eq('site_id', siteId!).limit(1),
        // aggregate_pages_daily is newer than the generated types.
        (supabase as any).from('aggregate_pages_daily').select('day').eq('site_id', siteId!).limit(1),
      ]);
      return (pv.data?.length ?? 0) > 0 || (agg.data?.length ?? 0) > 0;
    },
    staleTime: 5 * 60_000,
  });
}

/**
 * Guide or status view for the Setup tab (spec 2026-12-04), from data only. `loading` while the first
 * answers are out, so the tab never flashes the guide on a live site.
 */
export function useSetupState(siteId?: string) {
  const health = useMeasurementHealth(siteId);
  const ever = useEverHadData(siteId);
  const uptime = health.data?.checks.find((c) => c.key === 'uptime')?.evidence;
  const loading = health.isLoading || ever.isLoading;
  // A failed read never sends a live site back to the guide.
  const mode = health.isError || ever.isError ? 'status' : setupMode({
    signals: health.data?.signals,
    snippetSeenAt: uptime?.snippet_seen_at ?? null,
    everHadData: ever.data === true,
  });
  return { mode, loading, health };
}
