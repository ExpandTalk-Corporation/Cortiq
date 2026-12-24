import type { createClient } from './supabase.ts';

/** Sites whose owner turned alert emails on (weekly_report_settings.alert_emails, off by default). Throws on a database
 *  error, so a failed read is never taken for "off" and the alerts stay pending for the next run. */
export async function sitesWithAlertEmails(supabase: ReturnType<typeof createClient>, siteIds: string[]): Promise<Set<string>> {
  if (!siteIds.length) return new Set();
  const { data, error } = await supabase.from('weekly_report_settings').select('site_id').eq('alert_emails', true).in('site_id', siteIds);
  if (error) throw error;
  return new Set((data ?? []).map((r: { site_id: string }) => r.site_id));
}
