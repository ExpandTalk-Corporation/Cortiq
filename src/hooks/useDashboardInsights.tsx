import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export interface DashboardInsight {
  id: string;
  insight_type: string;
  title: string;
  description: string;
  action_items: any;
  priority: string;
  confidence_score: number | null;
  created_at: string;
  expires_at: string;
  run_id?: string | null;
}

/**
 * Saved, non-expired AI suggestions for a site (dashboard_insights). New ones are generated from
 * the AI panel (useAIAssistant.generateInsights); this hook lists and dismisses them.
 * React Query keys the list by site, so a slow answer for the previous site never shows under the new one.
 */
export function useDashboardInsights(siteId: string | null) {
  const queryClient = useQueryClient();
  const queryKey = ['dashboard-insights', siteId];
  const query = useQuery({
    queryKey,
    enabled: !!siteId,
    staleTime: 0, // the panel generates new ones; reopening it must show them
    queryFn: async (): Promise<DashboardInsight[]> => {
      const { data, error } = await supabase
        .from('dashboard_insights')
        .select('*')
        .eq('site_id', siteId!)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  const dismissInsight = async (insightId: string) => {
    const { error } = await supabase
      .from('dashboard_insights')
      .update({ expires_at: new Date().toISOString() })
      .eq('id', insightId);
    if (error) {
      console.error('Error dismissing insight:', error);
      return;
    }
    queryClient.setQueryData<DashboardInsight[]>(queryKey, (prev) => prev?.filter((i) => i.id !== insightId));
  };

  return {
    insights: query.data ?? [],
    loading: query.isFetching,
    error: query.error,
    fetchInsights: query.refetch,
    dismissInsight,
  };
}
