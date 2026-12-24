import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { computeGoalHealth, type GoalHealth, type HealthEvent, type HealthGoal } from '@/lib/goalHealth';
import { readAllRows } from '@/lib/readAllRows';

export type { GoalHealth, GoalHealthStatus } from '@/lib/goalHealth';

export function useConversionGoalHealth(siteId: string) {
  return useQuery({
    queryKey: ['conversion-goal-health', siteId],
    queryFn: async (): Promise<GoalHealth[]> => {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

      const { data: siteData, error: siteError } = await supabase
        .from('sites')
        .select('conversion_goals')
        .eq('id', siteId)
        .single();
      if (siteError) throw siteError;

      const goals = (siteData?.conversion_goals as unknown as HealthGoal[] | null) ?? [];
      if (goals.length === 0) return [];

      // tracking_sessions has no created_at column — it uses started_at.
      const { count, error: sessionsError } = await supabase
        .from('tracking_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('site_id', siteId)
        .gte('started_at', thirtyDaysAgo);
      if (sessionsError) throw sessionsError;
      if (count === null) throw new Error('The database returned no session count');

      const { rows } = await readAllRows<HealthEvent>((from, to) => supabase
        .from('conversion_events')
        .select('event_name, element_selector, session_id, created_at')
        .eq('site_id', siteId)
        .gte('created_at', thirtyDaysAgo)
        .order('created_at').order('id')
        .range(from, to));

      return computeGoalHealth(goals, rows, count);
    },
    staleTime: 5 * 60 * 1000,
    enabled: !!siteId,
  });
}
