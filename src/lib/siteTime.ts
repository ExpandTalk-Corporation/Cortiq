// src/lib/siteTime.ts
// Browser entry for site-local report days. The logic lives in the shared Edge Function module.
import { DEFAULT_TIME_ZONE, isValidTimeZone } from '../../supabase/functions/_shared/site-time.ts';

export * from '../../supabase/functions/_shared/site-time.ts';

/** The viewer's own IANA zone when valid (suggested for a new site), otherwise 'UTC'. */
export function browserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** Zones offered in the settings select: UTC first, then the runtime's IANA list (sorted). */
export function timeZoneOptions(current?: string | null): string[] {
  let list: string[] = [];
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    list = supported ? supported('timeZone') : [];
  } catch { /* older runtime: fall back below */ }
  const extra = [browserTimeZone(), current ?? ''].filter((z) => isValidTimeZone(z));
  const zones = new Set([...list, ...extra].filter((z) => z !== DEFAULT_TIME_ZONE && isValidTimeZone(z)));
  return [DEFAULT_TIME_ZONE, ...[...zones].sort()];
}

/**
 * Runs a site insert with the viewer's zone and retries once with 'UTC' when the database
 * rejects the zone (a name the browser knows but Postgres's tz database does not).
 */
export async function withBrowserTimeZone<T extends { error: { code?: string } | null }>(
  run: (timezone: string) => PromiseLike<T>,
): Promise<T> {
  const tz = browserTimeZone();
  const first = await run(tz);
  if (tz !== DEFAULT_TIME_ZONE && (first.error?.code === '22023' || first.error?.code === '23514')) {
    return run(DEFAULT_TIME_ZONE);
  }
  return first;
}
