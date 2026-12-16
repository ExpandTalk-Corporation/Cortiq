// supabase/functions/_shared/ga4-guard.ts
// Shared input checks and error handling for the GA4 Edge Functions.
//
// The browser only ever gets a fixed error code (plus a fixed sentence for it). Google's
// response bodies, exception messages and stack traces stay in the function log, with
// anything that looks like a token or key removed first. Dependency-free so the foundation
// tests can load it.

export type GA4ErrorCode =
  | 'invalid_request'
  | 'invalid_date_range'
  | 'forbidden'
  | 'site_not_found'
  | 'ga4_not_configured'
  | 'ga4_credentials_missing'
  | 'ga4_auth_failed'
  | 'ga4_permission_denied'
  | 'ga4_property_not_found'
  | 'ga4_quota_exceeded'
  | 'ga4_request_failed'
  | 'import_running'
  | 'internal_error';

export const GA4_ERROR_MESSAGES: Record<GA4ErrorCode, string> = {
  invalid_request: 'The request is missing a required field.',
  invalid_date_range: 'Dates must be YYYY-MM-DD, end on or after start, and stay within the allowed range.',
  forbidden: 'You do not have permission for this action.',
  site_not_found: 'Site not found.',
  ga4_not_configured: 'Google Analytics is not set up for this site.',
  ga4_credentials_missing: 'The GA4 service account is not configured.',
  ga4_auth_failed: 'Could not sign in to Google Analytics with the service account.',
  ga4_permission_denied: 'The GA4 service account has no access to this property.',
  ga4_property_not_found: 'The GA4 property could not be found.',
  ga4_quota_exceeded: 'Google Analytics quota exceeded. Try again later.',
  ga4_request_failed: 'Google Analytics returned an error.',
  import_running: 'An import is already running for this site. Try again when it has finished.',
  internal_error: 'Something went wrong. Try again later.',
};

/** An error that is safe to report to the browser as its code. */
export class GA4Error extends Error {
  readonly code: GA4ErrorCode;
  readonly status: number;
  /** Set for errors built from a Google response: its HTTP status and Google's error status word. */
  upstream?: { httpStatus: number; googleStatus: string | null };
  constructor(code: GA4ErrorCode, status: number) {
    super(code);
    this.name = 'GA4Error';
    this.code = code;
    this.status = status;
  }
}

export function ga4ErrorBody(code: GA4ErrorCode, extra: Record<string, unknown> = {}) {
  return { ...extra, error: code, message: GA4_ERROR_MESSAGES[code] };
}

/** Removes bearer tokens, OAuth access tokens, JWTs and PEM blocks from text bound for the log. */
export function redact(text: string, max = 300): string {
  return String(text)
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[pem]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[token]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[jwt]')
    .replace(/"(access_token|id_token|refresh_token|private_key|assertion)"\s*:\s*"[^"]*"/g, '"$1":"[redacted]"')
    .slice(0, max);
}

/**
 * Turns a failed Google response into a GA4Error and logs the status, Google's error status
 * and a short redacted excerpt. The body never reaches the browser.
 */
export async function upstreamError(response: Response, context: string): Promise<GA4Error> {
  const text = await response.text().catch(() => '');
  let googleStatus = '';
  try {
    const parsed = JSON.parse(text);
    googleStatus = typeof parsed?.error?.status === 'string' ? parsed.error.status
      : typeof parsed?.error === 'string' ? parsed.error : '';
  } catch { /* not JSON */ }
  console.error(`[${context}] Google API error`, response.status, googleStatus || '-', redact(text));

  const code = upstreamCode(response.status, googleStatus);
  const err = new GA4Error(code, code === 'ga4_quota_exceeded' ? 503 : 502);
  // Google's status word is a short enum (e.g. PERMISSION_DENIED); anything else is dropped.
  err.upstream = { httpStatus: response.status, googleStatus: /^[A-Za-z_]{1,40}$/.test(googleStatus) ? googleStatus : null };
  return err;
}

function upstreamCode(httpStatus: number, googleStatus: string): GA4ErrorCode {
  if (googleStatus === 'PERMISSION_DENIED' || httpStatus === 403) return 'ga4_permission_denied';
  if (googleStatus === 'NOT_FOUND' || httpStatus === 404) return 'ga4_property_not_found';
  if (googleStatus === 'RESOURCE_EXHAUSTED' || httpStatus === 429) return 'ga4_quota_exceeded';
  if (googleStatus === 'UNAUTHENTICATED' || googleStatus === 'invalid_grant' || httpStatus === 401) return 'ga4_auth_failed';
  return 'ga4_request_failed';
}

/** Logs any error server-side (redacted) and returns the code and status to send. */
export function toClientError(error: unknown, context: string): { code: GA4ErrorCode; status: number } {
  if (error instanceof GA4Error) return { code: error.code, status: error.status };
  const e = error as { name?: string; message?: string };
  console.error(`[${context}] unexpected error`, e?.name ?? 'Error', redact(e?.message ?? String(error)));
  return { code: 'internal_error', status: 500 };
}

/** Parses GA4_SERVICE_ACCOUNT_KEY without ever echoing its content in an error. */
export function parseServiceAccount(raw: string | undefined | null): { client_email: string; private_key: string } {
  if (!raw) throw new GA4Error('ga4_credentials_missing', 500);
  try {
    const key = JSON.parse(raw);
    if (typeof key?.client_email === 'string' && typeof key?.private_key === 'string') return key;
  } catch { /* fall through */ }
  console.error('[ga4] GA4_SERVICE_ACCOUNT_KEY is not a valid service account JSON');
  throw new GA4Error('ga4_credentials_missing', 500);
}

// ---------------------------------------------------------------------------------------
// Dates

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** GA4 Data API does not return data before this date. */
export const GA4_EARLIEST_DATE = '2015-08-14';

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isoDay(date: Date, offsetDays = 0): string {
  return new Date(date.getTime() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

/** True for a YYYY-MM-DD date between GA4's earliest date and tomorrow (UTC, allows time zones ahead). */
export function isGA4Date(value: unknown, today: Date = new Date()): value is string {
  return isIsoDate(value) && value >= GA4_EARLIEST_DATE && value <= isoDay(today, 1);
}

/**
 * A valid inclusive GA4 date range of at most maxDays days, or null. When both dates are
 * missing, the last defaultDays days (ending today) are used; one date alone is invalid.
 */
export function ga4Range(
  startDate: unknown,
  endDate: unknown,
  opts: { maxDays?: number; defaultDays?: number; today?: Date } = {},
): { startDate: string; endDate: string } | null {
  const today = opts.today ?? new Date();
  const maxDays = opts.maxDays ?? 366;
  if (startDate == null && endDate == null && opts.defaultDays) {
    return { startDate: isoDay(today, -(opts.defaultDays - 1)), endDate: isoDay(today) };
  }
  if (!isGA4Date(startDate, today) || !isGA4Date(endDate, today) || endDate < startDate) return null;
  const days = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / DAY_MS) + 1;
  return days <= maxDays ? { startDate, endDate } : null;
}

/** True when an already-parsed range lies inside the dates GA4 can answer for (see isGA4Date). */
export function inGA4Bounds(range: { startDate: string; endDate: string } | null | undefined, today: Date = new Date()): boolean {
  return !!range && isGA4Date(range.startDate, today) && isGA4Date(range.endDate, today);
}
