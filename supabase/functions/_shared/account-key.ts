// Account keys (companies.api_key_hash). The account key is an account-wide credential: it
// authenticates tracking for every site the owner has (track-event, aggregate-hit,
// link-click-counter) and OTLP spans (agent-telemetry). Older WordPress installs and snippets
// still send it, so it keeps working, but the database stores only its SHA-256 hash
// (lower-case hex of the UTF-8 bytes, the same format as api_keys.key_hash). Migration
// 20261231200003 backfills the hash; lookups never touch the plaintext column.

export async function accountKeyHash(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The company whose account key hashes to `key`'s hash, or null. Never throws on a bad key. */
// deno-lint-ignore no-explicit-any
export async function findCompanyByAccountKey<T = any>(supabase: any, key: string, columns: string): Promise<T | null> {
  if (typeof key !== 'string' || !key) return null;
  const { data, error } = await supabase
    .from('companies')
    .select(columns)
    .eq('api_key_hash', await accountKeyHash(key))
    .maybeSingle();
  if (error) return null;
  return (data ?? null) as T | null;
}
