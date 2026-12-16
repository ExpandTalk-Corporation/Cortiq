// Share links always expire (spec 2026-12-02 §11.8): 1–90 days, 30 by default.
export const SHARE_MAX_DAYS = 90;
export const SHARE_DEFAULT_DAYS = 30;

export function shareExpiryDays(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : SHARE_DEFAULT_DAYS;
  return Math.min(Math.max(n, 1), SHARE_MAX_DAYS);
}
