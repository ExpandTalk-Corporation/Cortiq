/**
 * True when this browser may be signed in: supabase-js has stored a session (`sb-<project>-auth-token`), or a
 * confirmation or recovery link just returned with one in the address. Without either there is nothing to load.
 */
export function mayHaveSession(storage: Storage | undefined, hash: string): boolean {
  if (/[#&]access_token=/.test(hash)) return true;
  try {
    return Object.keys(storage ?? {}).some((key) => /^sb-[^.]+-auth-token(?:\.|$)/.test(key));
  } catch {
    return false;
  }
}
