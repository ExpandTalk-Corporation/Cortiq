// Browser-less checks: follow redirects hop by hop (SSRF-checked), see whether tracking
// parameters survive, and read the Content-Security-Policy header.
import { assertSafeUrl, type Resolver } from '../safe-url.ts';
import { TRACKING_PARAMS, TRACKING_TEST_VALUES, type BasicAuth, type FetchObservation, type RedirectHop } from './types.ts';

export interface ProbeOptions {
  basicAuth?: BasicAuth | null;
  fetchImpl?: typeof fetch;
  resolve?: Resolver | null;
  maxHops?: number;
}

// No "Mozilla" prefix: some hosts (SiteGround, seen on example-site.com) reset the connection when a client claims to be a
// browser but its TLS handshake is not one. The real-browser probe uses Chrome's own user agent.
const USER_AGENT = 'CortIQ-TrackingCheck/1.0 (+https://cortiq.se/tracking-check/)';
const MAX_BODY = 2_000_000;
// Akamai's block page links its reference to errors.edgesuite.net (dots HTML-encoded in the raw body).
const CHALLENGE = /cf-chl|challenges\.cloudflare\.com|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha-delivery\.com|verify you are human|errors(\.|&#46;)edgesuite(\.|&#46;)net/i;

export function withTestParams(pageUrl: string): string {
  const u = new URL(pageUrl);
  for (const [k, v] of Object.entries(TRACKING_TEST_VALUES)) u.searchParams.set(k, v);
  return u.toString();
}

export async function safeGet(url: string, opts: ProbeOptions = {}) {
  const doFetch = opts.fetchImpl ?? fetch;
  const origin = new URL(url).origin;
  const authHeader = opts.basicAuth ? 'Basic ' + btoa(`${opts.basicAuth.username}:${opts.basicAuth.password}`) : null;
  const hops: RedirectHop[] = [];
  let current = url;
  for (let i = 0; i <= (opts.maxHops ?? 10); i++) {
    await assertSafeUrl(current, opts.resolve);
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
    if (authHeader && new URL(current).origin === origin) headers.Authorization = authHeader;
    const res = await doFetch(current, { redirect: 'manual', headers, signal: AbortSignal.timeout(8000) });
    hops.push({ url: current, status: res.status });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      current = new URL(location, current).toString();
      continue;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { hops, finalUrl: current, status: res.status, headers: res.headers, body: new TextDecoder().decode(bytes.slice(0, MAX_BODY)) };
  }
  throw new Error('Too many redirects');
}

export async function fetchProbe(pageUrl: string, opts: ProbeOptions = {}): Promise<FetchObservation> {
  const requestedUrl = withTestParams(pageUrl);
  try {
    const res = await safeGet(requestedUrl, opts);
    const finalUrl = new URL(res.finalUrl);
    return {
      requestedUrl,
      hops: res.hops,
      finalUrl: res.finalUrl,
      finalStatus: res.status,
      paramsLost: TRACKING_PARAMS.filter((p) => !finalUrl.searchParams.has(p)),
      csp: parseCsp(res.headers.get('content-security-policy')) ?? parseCsp(metaCsp(res.body)),
      cspReportOnly: parseCsp(res.headers.get('content-security-policy-report-only')),
      challenge: res.headers.get('cf-mitigated') === 'challenge' || ([403, 429, 503].includes(res.status) && CHALLENGE.test(res.body)),
      error: null,
    };
  } catch (e) {
    return { requestedUrl, hops: [], finalUrl: requestedUrl, finalStatus: 0, paramsLost: [], csp: null, cspReportOnly: null, challenge: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function parseCsp(header: string | null): Record<string, string[]> | null {
  if (!header) return null;
  const out: Record<string, string[]> = {};
  for (const part of header.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !(name.toLowerCase() in out)) out[name.toLowerCase()] = sources;
  }
  return out;
}

/** The content of a <meta http-equiv="Content-Security-Policy"> tag, or null. */
export function metaCsp(html: string): string | null {
  for (const tag of html.match(/<meta\s[^>]*>/gi) ?? []) {
    if (!/http-equiv\s*=\s*["']?content-security-policy["'\s>\/]/i.test(tag)) continue;
    const m = tag.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (m) return (m[1] ?? m[2]).replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  }
  return null;
}

/** Does the policy allow `host` for `directive`? `host` may itself be a wildcard like "*.example.com". */
export function cspAllows(csp: Record<string, string[]>, directive: string, host: string): boolean {
  const sources = csp[directive] ?? csp['default-src'];
  if (!sources) return true;
  const want = host.toLowerCase();
  return sources.some((raw) => {
    const src = raw.toLowerCase();
    if (src === '*' || src === 'https:' || src === 'http:') return true;
    if (src.startsWith("'")) return false;
    const s = src.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    if (s === want) return true;
    if (s.startsWith('*.') && !want.startsWith('*.')) return want.endsWith(s.slice(1));
    return false;
  });
}
