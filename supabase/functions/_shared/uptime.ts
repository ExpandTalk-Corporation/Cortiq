// Uptime monitoring (migration 20261130000001_site_uptime.sql): fetch a site's home page and say whether it
// is down, loaded, or could not be judged, and whether the CortIQ snippet is in the HTML.
// Shared by the site-uptime Edge Function and the dashboard (src/components/dashboard/overview/PipelineAlerts.tsx).
import { safeFetch } from './safe-fetch.ts';
import type { Resolver } from './safe-url.ts';

export type UptimeKind = 'down' | 'snippet_missing';

export interface UptimeCheck {
  problem: 'down' | 'inconclusive' | null;
  status: number | null;
  detail: string | null;
  /** The loaded page contains the CortIQ snippet; null when it did not load. */
  snippetFound: boolean | null;
  /** x.y.z tracker version read from the page; null when it did not load or no version was found. */
  snippetVersion: string | null;
}

export interface UptimeAlert {
  id: string;
  site_id: string;
  kind: string;
  detail: string | null;
  opened_at: string;
  resolved_at: string | null;
}

// No "Mozilla" prefix, as for Tracking Check: some hosts reset the connection for a fake browser.
export const USER_AGENT = 'CortIQ-Uptime/1.0 (+https://cortiq.se/)';
const TIMEOUT_MS = 15_000;
const MAX_BODY = 1_000_000;
const MAX_HOPS = 5;

// The install snippet, the WordPress plugin and self-hosted copies all leave one of these in the HTML.
const SNIPPET = /cortiqConfig|<script\b[^>]*\bsrc=["'][^"']*cortiq/i;
// Bot challenges and walls that answer our fetch differently from a visitor.
export const CHALLENGE = /cf-chl|challenges\.cloudflare\.com|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha-delivery\.com|verify you are human/i;

/** https://<host>/ for a sites.domain value ("ekonom.biz", "https://www.x.se/"), or null. */
export function siteUrl(domain: string | null | undefined): string | null {
  const raw = (domain ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return `https://${url.host}/`;
  } catch {
    return null;
  }
}

export function hasSnippet(html: string): boolean {
  return SNIPPET.test(html);
}

// Tracker version in the home page HTML: a pinned SRI install loads /v/<x.y.z>/cortiq.js, the WordPress
// plugin adds ?ver=<x.y.z> to its cortiq*.js, and a vendored copy may carry spa-tracking.js?v=<x.y.z>.
// An auto-updating snippet has no version → null.
const PINNED_VERSION = /\/v\/(\d{1,4}\.\d{1,4}\.\d{1,4})\/cortiq\.js/i;
const WP_VERSION = /(?:cortiq|spa-tracking)[\w.-]*\.js\?(?:[^"'\s>]*&(?:amp;)?)?v(?:er)?=(\d{1,4}\.\d{1,4}\.\d{1,4})/i;

export function snippetVersion(html: string): string | null {
  return html.match(PINNED_VERSION)?.[1] ?? html.match(WP_VERSION)?.[1] ?? null;
}

/** Judges the final response of a check. */
export function classify(status: number, body: string): UptimeCheck {
  if (CHALLENGE.test(body)) return { problem: 'inconclusive', status, detail: 'Bot challenge', snippetFound: null, snippetVersion: null };
  if (status >= 200 && status < 300) return { problem: null, status, detail: null, snippetFound: hasSnippet(body), snippetVersion: snippetVersion(body) };
  // Basic auth (staging) or rate limiting says nothing about whether visitors reach the site.
  if (status === 401 || status === 429) return { problem: 'inconclusive', status, detail: `HTTP ${status}`, snippetFound: null, snippetVersion: null };
  return { problem: 'down', status, detail: `HTTP ${status}`, snippetFound: null, snippetVersion: null };
}

/** Fetches the page (redirects hop by hop, SSRF-checked) and classifies it. Never throws. */
export async function checkSite(url: string, opts: { fetchImpl?: typeof fetch; resolve?: Resolver | null } = {}): Promise<UptimeCheck> {
  try {
    const r = await safeFetch(url, {
      fetchImpl: opts.fetchImpl,
      resolve: opts.resolve,
      maxHops: MAX_HOPS,
      maxBytes: MAX_BODY,
      timeoutMs: TIMEOUT_MS,
      headers: () => ({ 'User-Agent': USER_AGENT }),
    });
    return classify(r.status, r.body);
  } catch (e) {
    if (e instanceof Error && /Too many redirects/.test(e.message)) {
      return { problem: 'down', status: null, detail: 'Redirect loop', snippetFound: null, snippetVersion: null };
    }
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    if (timeout) {
      return { problem: 'down', status: null, detail: 'No answer within 15 seconds', snippetFound: null, snippetVersion: null };
    }
    if (e instanceof Error && /Blocked host|Invalid URL|Only http|Credentials in URL/.test(e.message)) {
      return { problem: 'inconclusive', status: null, detail: 'Blocked address', snippetFound: null, snippetVersion: null };
    }
    return { problem: 'down', status: null, detail: 'No connection', snippetFound: null, snippetVersion: null };
  }
}

export const UPTIME_KINDS: Record<UptimeKind, { title: (host: string) => string; check: string }> = {
  down: {
    title: (host) => `${host} is down`,
    check: 'Open the site yourself and check with your host. Hosts suspend a site when they find malware on it — look for an email from them.',
  },
  snippet_missing: {
    title: (host) => `The CortIQ snippet is gone from ${host}`,
    check: 'The home page loads but no longer contains the CortIQ snippet. If nobody changed the site, check for a replaced theme, a restored backup or unauthorised changes.',
  },
};

/** "ekonom.biz is down since 14:35 (HTTP 403)." */
export function uptimeSentence(alert: Pick<UptimeAlert, 'kind' | 'detail' | 'opened_at'>, host: string): string {
  const kind = UPTIME_KINDS[alert.kind as UptimeKind];
  const since = new Date(alert.opened_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Stockholm' });
  return `${kind ? kind.title(host) : alert.kind} since ${since}${alert.detail ? ` (${alert.detail})` : ''}.`;
}

export function hostOf(domain: string): string {
  return domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
}

/** Shown in the dashboard while RESEND_API_KEY is not set: alerts then only appear there. */
export const EMAIL_SETUP_STEPS = [
  'In Resend, create an API key with Sending access, restricted to the cortiq.se domain.',
  'Under Domains in Resend, add cortiq.se and add its DKIM, SPF and MX records at the DNS host (Loopia). Wait until it shows Verified.',
  'Set the Edge Function secrets: supabase secrets set RESEND_API_KEY=re_… ALERT_EMAIL_FROM="CortIQ <alerts@cortiq.se>"',
  'The next uptime check (within 5 minutes) picks the key up and this notice disappears. Then turn on the emails you want under Measurement health; they are off by default.',
];
