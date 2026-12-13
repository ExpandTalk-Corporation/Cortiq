// Owner-only sensitivity data (spec 2026-12-12 §5). Everything is read under RLS; rows exist only for sites in
// CortIQ's test programme (privacy_risk_enabled), so the hooks return nothing elsewhere.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Art9Category } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import type { DecisionStatus } from '../../supabase/functions/_shared/privacy-intel/sensitive-paths.ts';
import type { OwnerRiskSection } from '../../supabase/functions/_shared/tracking-check/owner-risk.ts';

// The generated types do not know the phase 3 tables yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export interface SensitivePathRow {
  id: string; path_pattern: string; category: Art9Category; status: DecisionStatus;
  source: 'term' | 'customer'; matched_term: string | null; decided_at: string | null;
}

export function usePrivacyRiskEnabled(siteId?: string) {
  return useQuery({
    queryKey: ['privacy-risk', 'enabled', siteId],
    enabled: !!siteId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await db.rpc('privacy_risk_enabled', { p_site: siteId });
      if (error) throw error;
      return data === true;
    },
  });
}

export function useSensitivePaths(siteId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['privacy-risk', 'paths', siteId],
    enabled: !!siteId && enabled,
    queryFn: async () => {
      const { data, error } = await db.from('site_sensitive_paths')
        .select('id, path_pattern, category, status, source, matched_term, decided_at')
        .eq('site_id', siteId).order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as SensitivePathRow[];
    },
  });
}

export function useSensitivePathMutations(siteId: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['privacy-risk', 'paths', siteId] });
  const decide = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'confirmed' | 'rejected' }) => {
      const { error } = await db.from('site_sensitive_paths').update({ status }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: done,
  });
  const add = useMutation({
    mutationFn: async (row: { path_pattern: string; category: Art9Category; status: 'confirmed' | 'rejected' }) => {
      const { error } = await db.from('site_sensitive_paths').insert({ site_id: siteId, ...row });
      if (error) throw error;
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('site_sensitive_paths').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: done,
  });
  return { decide, add, remove };
}

export function useOwnerRisk(runId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['privacy-risk', 'owner', runId],
    enabled: !!runId && enabled,
    queryFn: async () => {
      const { data, error } = await db.from('tracking_check_owner_risk').select('site_id, data').eq('run_id', runId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as { site_id: string; data: OwnerRiskSection } | null;
    },
  });
}
