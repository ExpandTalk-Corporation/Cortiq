import { createClient } from '../_shared/supabase.ts';
import { sendAlertEmail } from '../_shared/resend.ts';
import { sealKeyFromEnv } from '../_shared/sealed-secret.ts';
import {
  REPORT_SERIES, addDays, reportLine, unsubscribeToken, unsubscribeTokenMatches, weeklyReportEmail, type SeriesDay,
} from '../_shared/weekly-report.ts';

// Hourly from pg_cron (x-cron-secret; verify_jwt is off in config.toml). Emails the owner of each site that turned the
// weekly report on, Monday morning in the site's time zone (weekly_reports_due). Sends nothing without RESEND_API_KEY.
// POST ?unsubscribe=<site>&token=<hmac> is the one-click unsubscribe that mail programs call (RFC 8058). GET changes nothing.

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const secret = sealKeyFromEnv();
  const params = new URL(req.url).searchParams;

  const unsubscribe = params.get('unsubscribe');
  if (unsubscribe !== null) {
    if (!secret || !(await unsubscribeTokenMatches(unsubscribe, params.get('token') ?? '', secret))) return new Response('Invalid link', { status: 403 });
    const { error } = await supabase.from('weekly_report_settings').update({ enabled: false }).eq('site_id', unsubscribe);
    if (error) { console.error('weekly report unsubscribe', error); return new Response('Try again later', { status: 500 }); }
    return new Response('The weekly report is turned off.');
  }

  const { data: ok } = await supabase.rpc('weekly_report_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') });
  if (ok !== true) return new Response('Unauthorized', { status: 401 });
  const apiKey = Deno.env.get('RESEND_API_KEY');
  if (!apiKey || !secret) return Response.json({ configured: false, sent: 0 });

  const { data: due, error: dueError } = await supabase.rpc('weekly_reports_due');
  if (dueError) { console.error('weekly_reports_due', dueError); return Response.json({ error: 'check failed' }, { status: 500 }); }

  let sent = 0;
  let failed = 0;
  for (const site of due ?? []) {
    try {
      const { data: owner } = await supabase.auth.admin.getUserById(site.user_id);
      const to = owner?.user?.email;
      if (!to) continue;
      const weekStart: string = site.week_start;
      const weekEnd = addDays(weekStart, 6);

      // Every read must succeed: a report with a failed read would show missing data as "not measured".
      const lines = [];
      for (const s of REPORT_SERIES) {
        const { data, error } = await supabase.rpc('get_measurement_series', {
          p_site_id: site.site_id, p_series: s.key, p_from: addDays(weekStart, -7), p_to: weekEnd });
        if (error) throw error;
        lines.push(reportLine(s, (data ?? []) as SeriesDay[], weekStart));
      }
      let openAlerts = 0;
      for (const table of ['uptime_alerts', 'pipeline_alerts', 'conversion_alerts']) {
        const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).eq('site_id', site.site_id).is('resolved_at', null);
        if (error) throw error;
        openAlerts += count ?? 0;
      }
      const { data: lost, error: lostError } = await supabase.from('ingest_failures_daily').select('failures')
        .eq('site_id', site.site_id).eq('kind', 'page_view').gte('day', weekStart).lte('day', weekEnd);
      if (lostError) throw lostError;
      const lostPageViews = (lost ?? []).reduce((n: number, r: { failures: number }) => n + r.failures, 0);

      const { data: claimed, error: claimError } = await supabase.rpc('claim_weekly_report', { p_site_id: site.site_id, p_week: weekStart });
      if (claimError) throw claimError;
      if (!claimed) continue;

      const link = `${Deno.env.get('SUPABASE_URL')}/functions/v1/weekly-report?unsubscribe=${site.site_id}&token=${await unsubscribeToken(site.site_id, secret)}`;
      let delivered = false;
      try {
        delivered = await sendAlertEmail({
          apiKey, to, context: site.site_id, ...weeklyReportEmail({ domain: site.domain, weekStart, lines, openAlerts, lostPageViews }),
          headers: { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        });
      } finally {
        // Not delivered: give the claim back, so the next hourly run tries again until Tuesday night.
        const { error } = await supabase.from('weekly_report_settings')
          .update(delivered ? { last_sent_at: new Date().toISOString() } : { last_week: addDays(weekStart, -7) }).eq('site_id', site.site_id);
        if (error) console.error('weekly report status', site.site_id, error);
      }
      if (delivered) sent++; else failed++;
    } catch (err) {
      failed++;
      console.error('weekly report', site.site_id, err);
    }
  }
  return Response.json({ configured: true, due: due?.length ?? 0, sent, failed });
});
