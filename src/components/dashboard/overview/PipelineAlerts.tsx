// src/components/dashboard/overview/PipelineAlerts.tsx
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, MailX } from 'lucide-react';
import { LoadError } from '@/components/dashboard/LoadError';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { supabase } from '@/integrations/supabase/client';
import { PIPELINES, alertSentence, type Pipeline, type PipelineAlert } from '../../../../supabase/functions/_shared/pipeline-alerts.ts';
import { EMAIL_SETUP_STEPS, UPTIME_KINDS, hostOf, uptimeSentence, type UptimeAlert, type UptimeKind } from '../../../../supabase/functions/_shared/uptime.ts';
import { CONVERSION_ALERT_KINDS, conversionAlertSentence, type ConversionAlert, type ConversionAlertKind } from '../../../../supabase/functions/_shared/conversion-alerts.ts';

/**
 * Open alerts from the 5-minute uptime check (site down, snippet gone), the hourly pipeline-freshness
 * check (pipelines that went silent), and the hourly conversion alert check (goals and forms).
 * Also page views that could not be stored in the chosen period (ingest_failures_daily).
 * showAllClear renders a one-line "all clear" instead of nothing (used on the Alerts tab).
 * While RESEND_API_KEY is not set, the Alerts tab and any open alert say that emails are off and how to set them up.
 */
export function PipelineAlerts({ siteId, showAllClear = false }: { siteId: string; showAllClear?: boolean }) {
  const { filters } = useDashboardFilters();
  const { data, isSuccess, error: pipelineError, refetch: refetchPipeline } = useQuery({
    queryKey: ['pipeline-alerts', siteId],
    queryFn: async (): Promise<PipelineAlert[]> => {
      const { data, error } = await supabase
        .from('pipeline_alerts')
        .select('id, site_id, pipeline, last_seen_at, expected, opened_at, resolved_at')
        .eq('site_id', siteId)
        .is('resolved_at', null)
        .order('opened_at');
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 5 * 60_000,
  });
  const { data: uptime, isSuccess: uptimeSuccess, error: uptimeError, refetch: refetchUptime } = useQuery({
    queryKey: ['uptime-alerts', siteId],
    queryFn: async (): Promise<(UptimeAlert & { sites: { domain: string } | null })[]> => {
      const { data, error } = await supabase
        .from('uptime_alerts')
        .select('id, site_id, kind, detail, opened_at, resolved_at, sites(domain)')
        .eq('site_id', siteId)
        .is('resolved_at', null)
        .order('opened_at');
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
  const { data: conversions, isSuccess: conversionsSuccess, error: conversionsError, refetch: refetchConversions } = useQuery({
    queryKey: ['conversion-alerts', siteId],
    queryFn: async (): Promise<ConversionAlert[]> => {
      const { data, error } = await supabase
        .from('conversion_alerts')
        .select('id, site_id, kind, subject, detail, opened_at, resolved_at')
        .eq('site_id', siteId)
        .is('resolved_at', null)
        .order('opened_at');
      if (error) throw error;
      // kind is CHECK-limited text and detail is jsonb, both written only by check_conversion_alerts().
      return (data ?? []) as unknown as ConversionAlert[];
    },
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
  });
  const { data: lostViews, isSuccess: lostSuccess, error: lostError, refetch: refetchLost } = useQuery({
    queryKey: ['ingest-failures', siteId, filters.from, filters.to],
    queryFn: async (): Promise<{ total: number; days: number }> => {
      const { data, error } = await supabase
        .from('ingest_failures_daily')
        .select('failures')
        .eq('site_id', siteId).eq('kind', 'page_view')
        .gte('day', filters.from).lte('day', filters.to);
      if (error) throw error;
      return { total: (data ?? []).reduce((s, r) => s + r.failures, 0), days: data?.length ?? 0 };
    },
    staleTime: 60_000,
  });
  const readError = uptimeError ?? pipelineError ?? conversionsError ?? lostError;
  const errorBox = readError
    ? <LoadError error={readError} what="alerts" onRetry={() => { refetchUptime(); refetchPipeline(); refetchConversions(); refetchLost(); }} />
    : null;
  const lostBox = lostViews && lostViews.total > 0 ? (
    <div role="alert" className="flex gap-2 rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
      <div>
        <p className="font-medium">
          {lostViews.total.toLocaleString('en-US')} page {lostViews.total === 1 ? 'view' : 'views'} could not be stored in this period because of a database error.
        </p>
        <p className="text-muted-foreground">
          The page views are missing from the reports on {lostViews.days} {lostViews.days === 1 ? 'day' : 'days'}. The real number is higher than the number shown.
        </p>
      </div>
    </div>
  ) : null;
  const { data: email } = useQuery({
    queryKey: ['alert-email-status'],
    queryFn: async (): Promise<{ configured: boolean } | null> => {
      const { data, error } = await supabase
        .from('alert_email_status').select('configured').maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: 5 * 60_000,
  });
  const emailNote = email && !email.configured ? (
    <div className="flex gap-2 rounded-lg border p-4 text-sm">
      <MailX className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div>
        <p className="font-medium">Email alerts are off: Resend is not configured. Alerts only show here.</p>
        <ol className="mt-1 list-decimal space-y-1 pl-4 text-muted-foreground">
          {EMAIL_SETUP_STEPS.map((step) => <li key={step}>{step}</li>)}
        </ol>
      </div>
    </div>
  ) : null;
  const uptimeBox = uptime?.length ? (
    <div role="alert" className="space-y-2 rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-sm">
      {uptime.map((a) => (
        <div key={a.id} className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <div>
            <p className="font-medium">{uptimeSentence(a, hostOf(a.sites?.domain ?? ''))}</p>
            <p className="text-muted-foreground">{UPTIME_KINDS[a.kind as UptimeKind]?.check}</p>
          </div>
        </div>
      ))}
    </div>
  ) : null;
  const conversionBox = conversions?.length ? (
    <div role="alert" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
      {conversions.map((a) => (
        <div key={a.id} className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-medium">{conversionAlertSentence(a)}</p>
            <p className="text-muted-foreground">{CONVERSION_ALERT_KINDS[a.kind as ConversionAlertKind]?.check}</p>
          </div>
        </div>
      ))}
    </div>
  ) : null;
  const pipelineBox = data?.length ? (
    <div role="alert" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
      {data.map((a) => (
        <div key={a.id} className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-medium">{alertSentence(a)}</p>
            <p className="text-muted-foreground">{PIPELINES[a.pipeline as Pipeline]?.check}</p>
          </div>
        </div>
      ))}
    </div>
  ) : null;
  if (!uptimeBox && !pipelineBox && !conversionBox && !lostBox && !errorBox) {
    if (!showAllClear || !isSuccess || !uptimeSuccess || !conversionsSuccess || !lostSuccess) return null;
    return (
      <>
        <div className="flex gap-2 rounded-lg border p-4 text-sm text-muted-foreground">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
          <p>Site up, data arriving and conversions normal. Uptime is checked every 5 minutes, data and conversions every hour.</p>
        </div>
        {emailNote}
      </>
    );
  }
  return <>{errorBox}{uptimeBox}{lostBox}{pipelineBox}{conversionBox}{emailNote}</>;
}
