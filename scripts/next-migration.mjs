// Prints the next migration version prefix: today (UTC), strictly after the latest migration.
//
//   node scripts/next-migration.mjs            → e.g. 20261204100026
//   node scripts/next-migration.mjs my_change  → e.g. supabase/migrations/20261204100026_my_change.sql
//
// The Supabase CLI uses the leading digits of the file name as the version and records it remotely, so a
// version must never be "latest + 1 day": a future version blocks every later migration dated before it and
// has to be repaired on the remote DB. tests/foundation/migration-dates.test.mjs enforces this.
//
// Migrations up to 2026-12-31 were dated ahead and are already applied remotely under those versions, so they
// are never renamed. Until that chain is caught up, the next version continues it (latest + 1 s, at most
// LEGACY_FUTURE_CEILING); from 2027 the "not after tomorrow" rule applies with no exception.
import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../supabase/migrations/', import.meta.url));

/** Last instant a version may be dated ahead of today: end of the already-applied future-dated chain. */
export const LEGACY_FUTURE_CEILING = Date.UTC(2026, 11, 31, 23, 59, 59);

/** 14-digit prefix (YYYYMMDDHHMMSS) → Date (UTC), or null when it is not a valid timestamp. */
export function parsePrefix(prefix) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(prefix);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const ok = date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
    && date.getUTCHours() === h && date.getUTCMinutes() === mi && date.getUTCSeconds() === s;
  return ok ? date : null;
}

/** Date → 14-digit prefix in UTC. */
export function formatPrefix(date) {
  return date.toISOString().slice(0, 19).replace(/\D/g, '');
}

/** The latest 14-digit migration version in the directory, or null. */
export function latestMigrationPrefix(dir = MIGRATIONS_DIR) {
  return readdirSync(dir).map((f) => f.match(/^(\d{14})_.*\.sql$/)?.[1]).filter(Boolean).sort().at(-1) ?? null;
}

/**
 * Next migration prefix: max(latest + 1 s, today 00:00:01 UTC). Always a valid timestamp and never a later
 * day than today, with one day of slack for a local date ahead of UTC (the guard test allows the same), except
 * while continuing the applied future-dated chain (≤ LEGACY_FUTURE_CEILING).
 * Throws when the latest migration is dated further ahead: fix that one instead of continuing the chain.
 */
export function nextMigrationPrefix(dir = MIGRATIONS_DIR, today = new Date()) {
  const dayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const latest = latestMigrationPrefix(dir);
  const latestDate = latest ? parsePrefix(latest) : null;
  if (latest && !latestDate) throw new Error(`latest migration ${latest} is not a valid YYYYMMDDHHMMSS timestamp`);
  const next = Math.max(latestDate ? latestDate.getTime() + 1000 : 0, dayStart + 1000);
  if (next >= dayStart + 2 * 86_400_000 && next > LEGACY_FUTURE_CEILING) {
    throw new Error(`latest migration ${latest} is dated after tomorrow (UTC); rename it to today before adding more`);
  }
  return formatPrefix(new Date(next));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const prefix = nextMigrationPrefix();
  const name = process.argv[2];
  console.log(name ? `supabase/migrations/${prefix}_${name.replace(/\.sql$/, '')}.sql` : prefix);
}
