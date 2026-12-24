// Link check of the selected site: latest run, open findings, start a run. Spec: 2026-12-24-site-quality-checks-design.md.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

const RUN_COLUMNS = 'id, status, created_at, finished_at, pages_found, pages_planned, pages_tested, links_found, links_tested, error';
export const isActive = (status?: string) => status === 'queued' || status === 'running';

export function useLinkCheck(siteId: string) {
  const client = useQueryClient();
  const runs = useQuery({
    queryKey: ['link-check-runs', siteId],
    refetchInterval: (q) => (isActive(q.state.data?.[0]?.status) ? 30_000 : false),
    queryFn: async () => {
      const { data, error } = await supabase.from('site_quality_runs').select(RUN_COLUMNS)
        .eq('site_id', siteId).order('created_at', { ascending: false }).limit(10);
      if (error) throw error;
      return data;
    },
  });
  const finishedId = runs.data?.find((r) => !isActive(r.status))?.id ?? null;
  const findings = useQuery({
    queryKey: ['link-check-findings', siteId, finishedId],
    enabled: finishedId !== null,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_link_findings', { p_site_id: siteId });
      if (error) throw error;
      return data;
    },
  });
  const start = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('start_link_check', { p_site_id: siteId });
      if (error) throw error;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['link-check-runs', siteId] }),
  });
  return { runs, findings, start };
}
