import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { FunnelStep } from '@/lib/funnelSteps';

export type SavedFunnel = { id: string; funnel_name: string; steps: FunnelStep[]; backfill_pending: boolean };

/** Saved funnels for a site. RLS on funnels limits rows to the owner's sites. */
export function useFunnels(siteId: string | null) {
  const qc = useQueryClient();
  const key = ['funnels', siteId];

  const list = useQuery({
    queryKey: key,
    queryFn: async (): Promise<SavedFunnel[]> => {
      // steps_version/backfill_pending are newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any)
        .from('funnels')
        .select('id, funnel_name, steps, backfill_pending')
        .eq('site_id', siteId)
        .eq('is_active', true)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!siteId,
  });

  const save = useMutation({
    mutationFn: async (f: { id?: string; funnel_name: string; steps: FunnelStep[] }) => {
      const row = { site_id: siteId, funnel_name: f.funnel_name.trim(), steps: f.steps, is_active: true };
      const q = f.id
        ? (supabase as any).from('funnels').update(row).eq('id', f.id).select('id').single()
        : (supabase as any).from('funnels').insert(row).select('id').single();
      const { data, error } = await q;
      if (error) throw error;
      return data.id as string;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['funnel-report', siteId] });
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      // ON DELETE CASCADE removes the funnel's funnel_daily rows.
      const { error } = await (supabase as any).from('funnels').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { ...list, save, remove };
}
