// SHA-256 of a bearer-style token, as lower-case hex of its UTF-8 bytes. Matches SQL
// encode(sha256(convert_to(token, 'UTF8')), 'hex'), so migrations can backfill the same value.
// Used for tokens that are only ever compared, never shown again: Tracking Check share links
// (tracking_check_runs.share_token_hash) and canary tokens (canary_hits.token_hash).

export async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
