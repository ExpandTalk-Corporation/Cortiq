// Weekly report by email: what it holds and how it reads. Pure, except the HMAC for the unsubscribe link.
// A series without a measured day is "not measured", never 0; a change is shown only between two full weeks.
import { escapeHtml } from './resend.ts';
import { addDays } from './site-time.ts';

export { addDays };

export interface SeriesDay { day: string; value: number | null; coverage: 'measured' | 'not_measured' | 'unknown' }

/** get_measurement_series keys, in the order of the email. Counts only: no visitor, page or lead is named. */
export const REPORT_SERIES = [
  { key: 'aggregate_visits', label: 'Visits, counted without consent', how: 'Turn on aggregate measurement under Settings → GDPR.' },
  { key: 'sessions', label: 'Visits after consent', how: 'Install the tracking script and a consent banner.' },
  { key: 'page_views', label: 'Page views after consent', how: 'Install the tracking script and a consent banner.' },
  { key: 'goal_conversions', label: 'Goal conversions', how: 'Add a conversion goal.' },
  { key: 'form_completions', label: 'Forms submitted', how: 'Form tracking needs full tracking mode.' },
  { key: 'server_hits', label: 'Visits from AI bots and agents', how: 'Install the server-side adapter.' },
] as const;

export interface ReportLine { label: string; how: string; total: number | null; days: number; changePct: number | null }

/** `days` holds the reported week and the week before it. */
export function reportLine(series: { label: string; how: string }, days: SeriesDay[], weekStart: string): ReportLine {
  const week = (from: string) => {
    const measured = days.filter((d) => d.day >= from && d.day < addDays(from, 7) && d.coverage === 'measured' && d.value !== null);
    return { days: measured.length, total: measured.length ? measured.reduce((s, d) => s + Number(d.value), 0) : null };
  };
  const now = week(weekStart);
  const before = week(addDays(weekStart, -7));
  const comparable = now.days === 7 && before.days === 7 && before.total! > 0;
  return {
    label: series.label, how: series.how, total: now.total, days: now.days,
    changePct: comparable ? Math.round(((now.total! - before.total!) / before.total!) * 100) : null,
  };
}

export interface ReportInput { domain: string; weekStart: string; lines: ReportLine[]; openAlerts: number; lostPageViews: number }

const host = (domain: string) => domain.replace(/^https?:\/\//, '').replace(/\/$/, '');
const DASHBOARD = 'https://cortiq.se/dashboard';

export function weeklyReportEmail({ domain, weekStart, lines, openAlerts, lostPageViews }: ReportInput): { subject: string; html: string } {
  const site = host(domain);
  const row = (l: ReportLine) => {
    const value = l.total === null ? `Not measured<br><small>${escapeHtml(l.how)}</small>`
      : `<strong>${l.total.toLocaleString('en-US')}</strong>${l.days < 7 ? `<br><small>${l.days} of 7 days measured</small>` : ''}`;
    const change = l.changePct === null ? '' : `${l.changePct > 0 ? '+' : ''}${l.changePct}% from the week before`;
    return `<tr><td style="padding:6px 16px 6px 0">${escapeHtml(l.label)}</td><td style="padding:6px 16px 6px 0">${value}</td><td style="padding:6px 0">${change}</td></tr>`;
  };
  const notes = [
    openAlerts > 0 ? `${openAlerts} open ${openAlerts === 1 ? 'alert' : 'alerts'}. See Measurement health in the dashboard.` : '',
    lostPageViews > 0 ? `${lostPageViews.toLocaleString('en-US')} page ${lostPageViews === 1 ? 'view' : 'views'} could not be stored because of a database error, so the real number is higher.` : '',
  ].filter(Boolean);
  return {
    subject: `${site}: week ${weekStart} to ${addDays(weekStart, 6)}`,
    html: `<p>${escapeHtml(site)}, ${weekStart} to ${addDays(weekStart, 6)}.</p><table>${lines.map(row).join('')}</table>`
      + notes.map((n) => `<p>${escapeHtml(n)}</p>`).join('')
      + `<p><a href="${DASHBOARD}">Open the dashboard</a></p>`
      + `<p><small>You get this email because you turned on the weekly report for ${escapeHtml(site)}. Turn it off under <a href="${DASHBOARD}?tab=alerts">Measurement health</a>.</small></p>`,
  };
}

/** Token for one-click unsubscribe (RFC 8058): an HMAC of the site id, so nothing extra is stored. */
export async function unsubscribeToken(siteId: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`cortiq-weekly-report-unsubscribe-v1:${siteId}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function unsubscribeTokenMatches(siteId: string, token: string, secret: string): Promise<boolean> {
  const want = await unsubscribeToken(siteId, secret);
  if (token.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}
