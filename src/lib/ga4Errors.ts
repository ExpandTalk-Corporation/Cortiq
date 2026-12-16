// Maps the fixed error codes returned by the GA4 Edge Functions (supabase/functions/_shared/ga4-guard.ts)
// to user-facing text. The functions never return Google's own error bodies.

const MESSAGES: Record<string, string> = {
  invalid_request: 'The request is missing a required field.',
  invalid_date_range: 'Choose a valid date range (GA4 data starts 2015-08-14).',
  forbidden: 'You do not have permission for this action.',
  Forbidden: 'You do not have permission for this action.',
  Unauthorized: 'Your session has expired. Sign in again.',
  site_not_found: 'Site not found.',
  ga4_not_configured: 'Google Analytics is not set up for this site.',
  ga4_credentials_missing: 'The GA4 service account is not configured. Contact your administrator.',
  ga4_auth_failed: 'Could not sign in to Google Analytics with the service account.',
  ga4_permission_denied: 'The GA4 service account has no access to this property. Give it "Viewer" access in GA4 → Admin → Property access management.',
  ga4_property_not_found: 'The GA4 property could not be found. Check the GA4 Property ID.',
  ga4_quota_exceeded: 'Google Analytics quota exceeded. Try again later.',
  ga4_request_failed: 'Google Analytics returned an error.',
  import_running: 'An import is already running for this site. Try again when it has finished.',
  internal_error: 'Something went wrong. Try again later.',
};

/** The error code from a GA4 function call: from the JSON body of a non-2xx response, or from data.error. */
export async function ga4ErrorCode(error: unknown, data?: unknown): Promise<string | null> {
  const fromData = (data as { error?: unknown } | null | undefined)?.error;
  if (typeof fromData === 'string') return fromData;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- FunctionsHttpError carries the Response in `context`
    const body = await (error as any)?.context?.json?.();
    if (typeof body?.error === 'string') return body.error;
  } catch { /* body already read or not JSON */ }
  return null;
}

export function ga4ErrorMessage(code: string | null, fallback = 'Could not fetch data from Google Analytics.'): string {
  return (code && MESSAGES[code]) || fallback;
}

/** Convenience: resolve a function error straight to user-facing text. */
export async function ga4ErrorText(error: unknown, data?: unknown, fallback?: string): Promise<string> {
  return ga4ErrorMessage(await ga4ErrorCode(error, data), fallback);
}
