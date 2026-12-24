// Ratios for dashboard cards. null means "not measured / nothing to divide by" and is shown as such, never as 0.

/** part / whole as a fraction; null when a side is unmeasured or the whole is 0. */
export function ratio(part: number | null | undefined, whole: number | null | undefined): number | null {
  if (part == null || whole == null || !(whole > 0)) return null;
  return part / whole;
}

/** ratio × 100. */
export function percent(part: number | null | undefined, whole: number | null | undefined): number | null {
  const r = ratio(part, whole);
  return r === null ? null : r * 100;
}

/** Sum of the values; null as soon as one of them is not measured. */
export function sumOrNull(values: (number | null)[]): number | null {
  return values.reduce<number | null>((s, v) => (s === null || v === null ? null : s + v), 0);
}

/** Mean of the measured values; null when none is measured. */
export function meanMeasured(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length > 0 ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** "+12%", "−8%", "0%". */
export function signedPercent(value: number): string {
  const r = Math.round(value);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}%`;
}
