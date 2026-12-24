import { useQuery } from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { addDays } from '@/lib/siteTime';
import type { Headline, Hypothesis, Support } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { isDiagnosticEvidence, type DiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import type { SeriesPoint } from '../../supabase/functions/_shared/measurement-intel/series.ts';

export interface IncidentAnomaly {
  id: string; series: string; subject: { form_id?: string; goal_id?: string }; kind: string; method: string;
  observed: number; expected: { median: number; low: number; high: number };
}
export interface ShadowIncident {
  id: string; day_from: string; day_to: string; status: 'open' | 'resolved'; headline_cause: Headline; headline_support: Support;
  current_diagnosis_id: string | null; measurement_anomalies: IncidentAnomaly[];
}

/** Incidents of the detector. During shadow mode RLS returns rows to platform admins only. */
export function useShadowIncidents(siteId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['shadow-incidents', siteId],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<ShadowIncident[]> => {
      // The tables are newer than the generated types.
      const { data, error } = await (supabase as unknown as SupabaseClient)
        .from('measurement_incidents')
        .select('id, day_from, day_to, status, headline_cause, headline_support, current_diagnosis_id, measurement_anomalies(id, series, subject, kind, method, observed, expected)')
        .eq('site_id', siteId).order('day_to', { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as unknown as ShadowIncident[];
    },
  });
}

export interface IncidentDetails { seq: number; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[]; points: SeriesPoint[] }

/** The current diagnosis, and the leading series from 28 days before the incident to its end. */
export function useIncidentDetails(siteId: string, incident: ShadowIncident, enabled: boolean) {
  const lead = incident.measurement_anomalies[0];
  return useQuery({
    queryKey: ['incident-details', siteId, incident.id, incident.current_diagnosis_id, incident.day_to, lead?.id],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<IncidentDetails> => {
      const [diagnosis, series] = await Promise.all([
        incident.current_diagnosis_id === null ? null : (supabase as unknown as SupabaseClient)
          .from('measurement_incident_diagnoses').select('seq, hypotheses, evidence').eq('id', incident.current_diagnosis_id).maybeSingle(),
        !lead ? null : supabase.rpc('get_measurement_series', {
          p_site_id: siteId, p_series: lead.series, p_from: addDays(incident.day_from, -28), p_to: incident.day_to,
          ...(Object.keys(lead.subject ?? {}).length ? { p_subject: lead.subject } : {}),
        }),
      ]);
      if (diagnosis?.error) throw diagnosis.error;
      if (series?.error) throw series.error;
      const evidence: unknown = diagnosis?.data?.evidence;
      return {
        seq: diagnosis?.data?.seq ?? 1,
        hypotheses: (diagnosis?.data?.hypotheses ?? []) as Hypothesis[],
        evidence: Array.isArray(evidence) ? evidence.filter(isDiagnosticEvidence) : [],
        points: (series?.data ?? []) as SeriesPoint[],
      };
    },
  });
}
