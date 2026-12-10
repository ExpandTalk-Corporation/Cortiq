// One-off: seal or clear plaintext secrets left from before 20261231200004/20261231200009 (see
// _shared/seal-legacy.ts). Service role only; returns counts, never a secret.
//
//   curl -X POST -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
//        https://<project>.supabase.co/functions/v1/seal-legacy-secrets
//
// Swept to 0 on 2026-12-10; 20261231200010 + 20261231200011 then dropped the legacy columns, so
// this function now fails on its first query. Kept only until it is deleted.

import { createClient } from '../_shared/supabase.ts';
import { sealLegacySecrets, timingSafeEqualString } from '../_shared/seal-legacy.ts';
import { sealKeyFromEnv } from '../_shared/sealed-secret.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!serviceKey || !timingSafeEqualString(bearer, serviceKey)) return json({ error: 'Unauthorized' }, 401);

  const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', serviceKey);
  try {
    const report = await sealLegacySecrets(supabase, sealKeyFromEnv());
    return json({ ok: true, report });
  } catch (err) {
    // The message never carries a secret (fixed strings in seal-legacy.ts / sealed-secret.ts).
    return json({ ok: false, error: err instanceof Error ? err.message : 'failed' }, 500);
  }
});
