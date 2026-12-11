// supabase/functions/_shared/site-time.ts
// Site-local calendar days (spec docs/superpowers/specs/2026-12-04-site-timezone-design.md).
// Each site has an IANA timezone (sites.timezone, default 'UTC'); a report "day" is a local day
// in that zone, like a GA4 property timezone. The browser reads this file through
// src/lib/siteTime.ts; never a copy. Dependency-free so node --test can import it.
//
// SQL twin: public.site_tz / site_day / use_site_timezone (migration 20261231200012).

export const DEFAULT_TIME_ZONE = 'UTC';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
// Same shape as the sites_timezone_shape CHECK: full IANA names only. Abbreviations (CET) and
// POSIX strings (UTC+3, whose sign is inverted) are rejected.
const TZ_SHAPE = /^(UTC|[A-Za-z]+(\/[A-Za-z0-9_+-]+){1,2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** True for a full IANA zone name the runtime knows (and 'UTC'). */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length > 64 || !TZ_SHAPE.test(tz) || /^(posix|right)\//.test(tz)) return false;
  try {
    partsFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** The zone itself when valid, otherwise 'UTC' (the column default). */
export function normalizeTimeZone(tz: unknown): string {
  return isValidTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
}

function localParts(ms: number, tz: string) {
  const p: Record<string, number> = {};
  for (const { type, value } of partsFormatter(tz).formatToParts(new Date(ms))) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Offset of the zone from UTC at an instant, in ms (Stockholm summer = +7 200 000). */
export function zoneOffsetMs(instant: Date | number, tz: string): number {
  const ms = typeof instant === 'number' ? instant : instant.getTime();
  const whole = Math.floor(ms / 1000) * 1000;
  const p = localParts(whole, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}

/** The local calendar day (YYYY-MM-DD) of an instant in the zone. */
export function dayInZone(instant: Date | number | string, tz: string): string {
  const ms = instant instanceof Date ? instant.getTime() : typeof instant === 'number' ? instant : Date.parse(instant);
  const p = localParts(ms, normalizeTimeZone(tz));
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Today in the zone. */
export function todayInZone(tz: string, now: Date = new Date()): string {
  return dayInZone(now, tz);
}

/** YYYY-MM-DD shifted by whole calendar days. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The first instant of a local day: local midnight as a UTC Date. DST-safe; where midnight
 * itself does not exist (a spring-forward at 00:00, e.g. America/Santiago) it is the first
 * instant that does, which is what Postgres' `day::timestamp AT TIME ZONE tz` returns.
 */
export function zonedMidnightUtc(day: string, tz: string): Date {
  if (!ISO_DATE.test(day)) throw new RangeError(`invalid day: ${day}`);
  const zone = normalizeTimeZone(tz);
  const wall = Date.parse(`${day}T00:00:00Z`);
  // Two fixed-point steps settle the offset on either side of a transition.
  let t = wall - zoneOffsetMs(wall, zone);
  t = wall - zoneOffsetMs(t, zone);
  // Midnight skipped by a transition: step forward to the first local instant of the day.
  for (let i = 0; i < 4 && dayInZone(t, zone) < day; i++) t += 3_600_000;
  // Landed past the start (local 01:00 after a fall-back at midnight): step back while still the same day.
  while (dayInZone(t - 3_600_000, zone) === day) t -= 3_600_000;
  return new Date(t);
}

/**
 * Timestamp bounds of an inclusive local-day range: local midnight of `from`, and local
 * midnight of the day after `to` (exclusive). Use as `.gte(col, start).lt(col, end)`.
 */
export function rangeBoundsInZone(from: string, to: string, tz: string): { start: string; end: string } {
  return {
    start: zonedMidnightUtc(from, tz).toISOString(),
    end: zonedMidnightUtc(addDays(to, 1), tz).toISOString(),
  };
}

/**
 * A [since, until) window for tools with optional `since`/`until` inputs (MCP, AI assistant).
 * A bare YYYY-MM-DD becomes local midnight in `tz`; a full timestamp is kept as given.
 * Defaults: since = local midnight 7 days ago, until = the next local midnight (exclusive).
 */
export function windowInZone(
  since: string | null | undefined, until: string | null | undefined, tz: string, now: Date = new Date(),
): { since: string; until: string } {
  const today = todayInZone(tz, now);
  const instant = (v: string) => (ISO_DATE.test(v) ? zonedMidnightUtc(v, tz).toISOString() : v);
  return {
    since: instant(since || addDays(today, -7)),
    until: instant(until || addDays(today, 1)),
  };
}

/** Length of a local day in hours: 24, or 23/25 on DST change days. */
export function dayLengthHours(day: string, tz: string): number {
  return (zonedMidnightUtc(addDays(day, 1), tz).getTime() - zonedMidnightUtc(day, tz).getTime()) / 3_600_000;
}

// ---------------------------------------------------------------------------------------------
// Edge Function lookup. One small read per site, cached per isolate for 60 s (same window as
// the jurisdiction policy cache); a failed read falls back to 'UTC' and is not cached.

type SitesClient = {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, v: string) => { maybeSingle: () => PromiseLike<{ data: { timezone?: unknown } | null; error: unknown }> };
    };
  };
};

const TZ_CACHE_MS = 60_000;
const tzCache = new Map<string, { tz: string; at: number }>();

/** The site's timezone ('UTC' when unknown). `client` is any supabase-js client. */
export async function siteTimeZone(client: unknown, siteId: string, nowMs: number = Date.now()): Promise<string> {
  const hit = tzCache.get(siteId);
  if (hit && nowMs - hit.at < TZ_CACHE_MS) return hit.tz;
  try {
    const { data, error } = await (client as SitesClient).from('sites').select('timezone').eq('id', siteId).maybeSingle();
    if (error) return DEFAULT_TIME_ZONE;
    const tz = normalizeTimeZone(data?.timezone);
    tzCache.set(siteId, { tz, at: nowMs });
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** Test hook. */
export function clearSiteTimeZoneCache(): void {
  tzCache.clear();
}
