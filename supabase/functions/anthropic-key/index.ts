// Anthropic BYOK key management (write-only from the browser's perspective).
// The key lives sealed in company_secrets (service-role-only, _shared/anthropic-key-store.ts)
// and is NEVER returned to the client. The browser can only: check whether a key exists (status), set one,
// or remove it. Status: anyone who can see one of the company's sites (owner or org member, via RLS).
// Save and remove: the account owner only (companyId = the caller's user id).

import { createClient } from '../_shared/supabase.ts';
import { loadAnthropicKey, removeAnthropicKey, storeAnthropicKey } from '../_shared/anthropic-key-store.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'Unauthorized' }, 401);

    const { action, companyId, key } = await req.json() as {
      action: 'status' | 'save' | 'remove';
      companyId: string;
      key?: string;
    };
    if (!companyId || !action) return json({ error: 'companyId and action are required' }, 400);

    // Ownership check: the caller must own at least one site under this company.
    // sites has no company_id column: the owner's user id is the company id (companies.id).
    // userClient is RLS-scoped, so this only returns rows the user may see.
    const { data: ownedSite } = await userClient
      .from('sites')
      .select('id')
      .eq('user_id', companyId)
      .limit(1)
      .maybeSingle();
    if (!ownedSite) return json({ error: 'Company not found or access denied' }, 403);
    // Org members can see the owner's sites, so the check above is not enough for writes: the key is
    // billed to the owner, and only the owner may set or remove it.
    if (action !== 'status' && companyId !== user.id) {
      return json({ error: 'Only the account owner can change the API key' }, 403);
    }

    const serviceClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    if (action === 'status') {
      const stored = await loadAnthropicKey(serviceClient, companyId);
      // Return only a boolean + a non-secret hint (last 4), never the key.
      return json({ hasKey: !!stored.key, last4: stored.key ? stored.last4 : null });
    }

    if (action === 'save') {
      const trimmed = (key ?? '').trim();
      if (!trimmed.startsWith('sk-ant-')) return json({ error: 'Key must start with sk-ant-' }, 400);
      try {
        await storeAnthropicKey(serviceClient, companyId, trimmed);
      } catch {
        return json({ error: 'Could not save key' }, 500);
      }
      return json({ hasKey: true, last4: trimmed.slice(-4) });
    }

    if (action === 'remove') {
      try {
        await removeAnthropicKey(serviceClient, companyId);
      } catch {
        return json({ error: 'Could not remove key' }, 500);
      }
      return json({ hasKey: false, last4: null });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (_err) {
    return json({ error: 'Internal server error' }, 500);
  }
});
