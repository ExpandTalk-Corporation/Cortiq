// Some tools put a generated id in the cookie or storage name itself (Optimizely writes
// "optimizely_data$$oeu<visitor id>r<random>$$<project id>$$variation_map" per visitor and experiment),
// so one tool can leave hundreds of names that differ only in the id. Reports list each such family once.
// Pure and browser-safe: used by the worker when it builds the matrix and findings, and by the report display
// so runs stored before this collapse read the same way.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A long hex run with both digits and letters (a hash or an id; all-digit runs are numbers below). */
const HEX = /[0-9a-f]{16,}/gi;
/** Digits, with decimals ("0.3399002308913641"); collapsed from 10 digits in all (a 13-digit visitor id, a
 *  timestamp), so a short site id or a GA4 measurement id with a few digits stays readable. */
const NUMBER = /\d+(?:\.\d+)*/g;
const MIN_DIGITS = 10;

/** The name with generated ids replaced by "*". Short ids such as a GA4 measurement id stay as they are. */
export function storedNameKey(name: string): string {
  return name
    .replace(UUID, '*')
    .replace(HEX, (m) => (/\d/.test(m) && /[a-f]/i.test(m) ? '*' : m))
    .replace(NUMBER, (m) => (m.replace(/\D/g, '').length >= MIN_DIGITS ? '*' : m));
}

/** Names with generated ids collapsed, each family once, in first-seen order. */
export function collapseNames(names: Iterable<string>): string[] {
  return [...new Set([...names].map(storedNameKey))];
}
