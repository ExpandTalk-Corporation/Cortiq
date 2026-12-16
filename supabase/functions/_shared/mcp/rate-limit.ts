// Atomic, fail-closed rate limit (spec §5.3). Any answer other than a boolean is "unavailable", never "ok".
import type { DbClient } from './types.ts';

export async function consumeRateLimit(client: DbClient, keyId: string, cost: number, limit: number, timeoutMs = 1500):
  Promise<'ok' | 'rate_limited' | 'rate_limit_unavailable'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  try {
    const res = await Promise.race([
      Promise.resolve(client.rpc('consume_rate_limit', { p_api_key_id: keyId, p_cost: cost, p_limit: limit })),
      timeout,
    ]);
    if (res === 'timeout' || res.error) return 'rate_limit_unavailable';
    if (res.data === true) return 'ok';
    if (res.data === false) return 'rate_limited';
    return 'rate_limit_unavailable';
  } catch {
    return 'rate_limit_unavailable';
  } finally {
    clearTimeout(timer);
  }
}
