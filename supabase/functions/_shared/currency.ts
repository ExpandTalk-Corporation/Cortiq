/** The first valid ISO 4217 code among the candidates, else null (= unknown; never a guess). */
export function currencyCode(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    const code = typeof c === 'string' ? c.trim().toUpperCase() : '';
    if (/^[A-Z]{3}$/.test(code)) return code;
  }
  return null;
}
