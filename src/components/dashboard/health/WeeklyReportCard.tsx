import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { LoadError } from '@/components/dashboard/LoadError';
import { loadErrorText } from '@/lib/loadError';

/** Opt-in for the weekly email (weekly-report) and alert emails (site-uptime, pipeline-freshness). Off by default; the owner is the only recipient. */
export function WeeklyReportCard({ siteId }: { siteId: string }) {
  const queryClient = useQueryClient();
  const queryKey = ['weekly-report', siteId];
  const { data, error, isLoading, refetch } = useQuery({
    queryKey,
    queryFn: async () => {
      const [settings, email] = await Promise.all([
        supabase.from('weekly_report_settings').select('enabled, alert_emails, last_sent_at').eq('site_id', siteId).maybeSingle(),
        supabase.from('alert_email_status').select('configured').maybeSingle(),
      ]);
      if (settings.error) throw settings.error;
      if (email.error) throw email.error;
      return { enabled: settings.data?.enabled ?? false, alertEmails: settings.data?.alert_emails ?? false, lastSentAt: settings.data?.last_sent_at ?? null, configured: email.data?.configured ?? false };
    },
  });
  const save = useMutation({
    mutationFn: async (change: { enabled?: boolean; alert_emails?: boolean }) => {
      const { error } = await supabase.from('weekly_report_settings').upsert({ site_id: siteId, ...change });
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (e) => toast.error(`The setting was not saved. Database error: ${loadErrorText(e)}`),
  });

  if (error) return <LoadError error={error} onRetry={refetch} what="email settings" />;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Emails from CortIQ</CardTitle>
        <CardDescription>
          Sent to the address you sign in with. The weekly report comes on Monday morning with visits, page views, conversions,
          forms, AI bot visits and open alerts: totals only, nothing about single visitors.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex items-center gap-3">
          <Switch id="weekly-report" checked={data?.enabled ?? false} disabled={isLoading || save.isPending} onCheckedChange={(v) => save.mutate({ enabled: v })} />
          <Label htmlFor="weekly-report">Send me the weekly report</Label>
        </div>
        <div className="flex items-center gap-3">
          <Switch id="alert-emails" checked={data?.alertEmails ?? false} disabled={isLoading || save.isPending} onCheckedChange={(v) => save.mutate({ alert_emails: v })} />
          <Label htmlFor="alert-emails">Email me when an alert opens and when it is resolved</Label>
        </div>
        {(data?.enabled || data?.alertEmails) && !data.configured && (
          <p className="text-amber-700 dark:text-amber-400">No email is sent yet: Resend is not set up. The steps are in the note above.</p>
        )}
        {data?.lastSentAt && <p className="text-muted-foreground">Weekly report last sent {new Date(data.lastSentAt).toLocaleString()}</p>}
      </CardContent>
    </Card>
  );
}
