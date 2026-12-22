// Outgoing webhooks: signing and one POST with SSRF checks, a timeout and no redirects.
// Pure (no Supabase, no Deno-only APIs at module level) so foundation tests import it in Node.
//
// Signature (Stripe/Standard-Webhooks style): X-CortIQ-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
// "<t>.<raw body>"> with the endpoint's secret. Receivers should reject a t older than 5 minutes.
// Response bodies are never read into storage: only the HTTP status and a short error code are kept.
import { assertSafeUrl, resolvePublic, type Resolver } from './safe-url.ts';

export const WEBHOOK_TIMEOUT_MS = 5000;
export const WEBHOOK_MAX_PER_SITE = 5;
export const WEBHOOK_USER_AGENT = 'CortIQ-Webhooks/1.0';

/** Every event a webhook can receive. Payloads carry no visitor identifiers (no IP, user agent, referrer, IDs). */
export const WEBHOOK_EVENTS = {
  'test': 'Test delivery sent from the dashboard',
  'uptime.down': 'The site stopped answering (two checks in a row)',
  'uptime.snippet_missing': 'The CortIQ snippet is gone from the home page (two checks in a row)',
  'uptime.resolved': 'An uptime alert above was resolved',
  'canary.hit': 'A canary token was used',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;

export type WebhookError =
  | 'invalid_url' | 'no_secret' | 'blocked_host' | 'https_only' | 'redirect_not_followed' | 'timeout' | 'network_error' | 'http_error';

export interface WebhookResult {
  status: 'success' | 'failed';
  httpStatus: number | null;
  error: WebhookError | null;
}

export interface PostOptions {
  fetchImpl?: typeof fetch;
  resolve?: Resolver | null;
  timeoutMs?: number;
  now?: () => number;
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

export async function signWebhook(secret: string, timestamp: number, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${body}`));
  return `t=${timestamp},v1=${hex(sig)}`;
}

/** A new signing secret: whsec_ + 32 random bytes, base64url. Shown to the owner once. */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return 'whsec_' + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Static check for a URL the owner types in: https, no credentials, not a private host literal, ≤ 2048 chars. */
export function webhookUrlProblem(raw: string): WebhookError | null {
  if (typeof raw !== 'string' || raw.length > 2048) return 'invalid_url';
  let url: URL;
  try { url = new URL(raw); } catch { return 'invalid_url'; }
  if (url.protocol !== 'https:') return 'https_only';
  if (url.username || url.password) return 'invalid_url';
  return null;
}

export async function postWebhook(
  rawUrl: string,
  secret: string,
  event: WebhookEvent,
  body: string,
  opts: PostOptions = {},
): Promise<WebhookResult> {
  const fail = (error: WebhookError, httpStatus: number | null = null): WebhookResult => ({ status: 'failed', httpStatus, error });
  const problem = webhookUrlProblem(rawUrl);
  if (problem) return fail(problem);

  let safe: URL;
  try {
    safe = opts.resolve === undefined ? await assertSafeUrl(rawUrl) : await assertSafeUrl(rawUrl, opts.resolve);
  } catch (e) {
    return fail(/blocked/i.test((e as Error).message) ? 'blocked_host' : 'invalid_url');
  }

  const timestamp = Math.floor((opts.now?.() ?? Date.now()) / 1000);
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(safe.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEBHOOK_USER_AGENT,
        'X-CortIQ-Event': event,
        'X-CortIQ-Signature': await signWebhook(secret, timestamp, body),
      },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as Error)?.name;
    return fail(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network_error');
  }
  await res.body?.cancel().catch(() => {});

  // DNS may have changed between the check and the request; a private answer now counts as blocked.
  try {
    await (opts.resolve === undefined ? resolvePublic(safe.hostname) : resolvePublic(safe.hostname, opts.resolve));
  } catch {
    return fail('blocked_host', res.status);
  }
  if (res.status >= 300 && res.status < 400) return fail('redirect_not_followed', res.status);
  if (res.status < 200 || res.status >= 300) return fail('http_error', res.status);
  return { status: 'success', httpStatus: res.status, error: null };
}

/** The JSON envelope every delivery uses. */
export function webhookEnvelope(event: WebhookEvent, siteId: string, data: Record<string, unknown>, id: string, createdAt: string) {
  return { id, event, created_at: createdAt, site_id: siteId, data };
}
