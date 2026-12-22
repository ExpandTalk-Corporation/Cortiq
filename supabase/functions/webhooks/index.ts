// Outgoing webhook endpoints for a site: the only writer of notification_channels rows with channel = 'webhook'
// and of webhook_secrets. Site owner only. The signing secret is returned once, on create and rotate, and never
// again; list returns endpoints and the last 20 deliveries without it.
import { createClient } from '../_shared/supabase.ts';
import { sealSecret } from '../_shared/sealed-secret.ts';
import { deliverToChannel } from '../_shared/webhook-dispatch.ts';
import { newWebhookSecret, webhookUrlProblem, WEBHOOK_MAX_PER_SITE, WEBHOOK_EVENTS } from '../_shared/webhook-send.ts';
import { assertSafeUrl } from '../_shared/safe-url.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

type Action = 'list' | 'create' | 'delete' | 'set_active' | 'rotate' | 'test';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const userClient = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'Unauthorized' }, 401);

    const body = await req.json().catch(() => ({})) as {
      action?: Action; siteId?: string; id?: string; url?: string; label?: string; active?: boolean;
    };
    const { action, siteId } = body;
    if (!action || !siteId) return json({ error: 'action and siteId are required' }, 400);

    const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const { data: site } = await admin.from('sites').select('id, user_id').eq('id', siteId).maybeSingle();
    // Owner only: org members can see the site, but the endpoints receive the owner's alerts.
    if (!site || site.user_id !== user.id) return json({ error: 'Only the site owner can manage webhooks' }, 403);

    const channelOf = async (id?: string) => {
      if (!id) return null;
      const { data } = await admin.from('notification_channels')
        .select('id, site_id, config, label, is_active')
        .eq('id', id).eq('site_id', siteId).eq('channel', 'webhook').maybeSingle();
      return data;
    };

    switch (action) {
      case 'list': {
        const [{ data: endpoints }, { data: deliveries }] = await Promise.all([
          admin.from('notification_channels').select('id, label, config, is_active, created_at')
            .eq('site_id', siteId).eq('channel', 'webhook').order('created_at', { ascending: false }),
          admin.from('webhook_deliveries').select('id, channel_id, event_type, status, http_status, error, delivered_at')
            .eq('site_id', siteId).order('delivered_at', { ascending: false }).limit(20),
        ]);
        const ids = (endpoints ?? []).map((e) => e.id);
        const { data: secrets } = ids.length
          ? await admin.from('webhook_secrets').select('channel_id').in('channel_id', ids)
          : { data: [] };
        const withSecret = new Set((secrets ?? []).map((s) => s.channel_id));
        return json({
          endpoints: (endpoints ?? []).map((e) => ({
            id: e.id, label: e.label, url: (e.config as { url?: string })?.url ?? '', is_active: e.is_active,
            created_at: e.created_at, has_secret: withSecret.has(e.id),
          })),
          deliveries: deliveries ?? [],
          events: WEBHOOK_EVENTS,
        });
      }

      case 'create': {
        const url = (body.url ?? '').trim();
        const problem = webhookUrlProblem(url);
        if (problem) return json({ error: problem === 'https_only' ? 'The URL must start with https://' : 'Invalid URL' }, 400);
        try { await assertSafeUrl(url); } catch { return json({ error: 'That host cannot receive webhooks' }, 400); }
        const { count } = await admin.from('notification_channels').select('id', { count: 'exact', head: true })
          .eq('site_id', siteId).eq('channel', 'webhook');
        if ((count ?? 0) >= WEBHOOK_MAX_PER_SITE) return json({ error: `At most ${WEBHOOK_MAX_PER_SITE} webhooks per site` }, 400);

        const secret = newWebhookSecret();
        const sealed = await sealSecret(secret, 'outgoing-webhook-secret');
        const { data: row, error } = await admin.from('notification_channels').insert({
          site_id: siteId, channel: 'webhook', label: (body.label ?? '').trim().slice(0, 100) || null,
          config: { url }, is_active: true,
        }).select('id').single();
        if (error || !row) return json({ error: 'Could not save the webhook' }, 500);
        const { error: secretError } = await admin.from('webhook_secrets').insert({ channel_id: row.id, secret_sealed: sealed });
        if (secretError) {
          await admin.from('notification_channels').delete().eq('id', row.id);
          return json({ error: 'Could not save the webhook' }, 500);
        }
        return json({ id: row.id, secret });
      }

      case 'rotate': {
        const ch = await channelOf(body.id);
        if (!ch) return json({ error: 'Not found' }, 404);
        const secret = newWebhookSecret();
        const { error } = await admin.from('webhook_secrets')
          .upsert({ channel_id: ch.id, secret_sealed: await sealSecret(secret, 'outgoing-webhook-secret') });
        if (error) return json({ error: 'Could not rotate the secret' }, 500);
        return json({ id: ch.id, secret });
      }

      case 'set_active': {
        const ch = await channelOf(body.id);
        if (!ch) return json({ error: 'Not found' }, 404);
        await admin.from('notification_channels').update({ is_active: body.active === true }).eq('id', ch.id);
        return json({ ok: true });
      }

      case 'delete': {
        const ch = await channelOf(body.id);
        if (!ch) return json({ error: 'Not found' }, 404);
        await admin.from('notification_channels').delete().eq('id', ch.id);
        return json({ ok: true });
      }

      case 'test': {
        const ch = await channelOf(body.id);
        if (!ch) return json({ error: 'Not found' }, 404);
        const { count: recent } = await admin.from('webhook_deliveries').select('id', { count: 'exact', head: true })
          .eq('channel_id', ch.id).eq('event_type', 'test').gte('delivered_at', new Date(Date.now() - 60_000).toISOString());
        if ((recent ?? 0) >= 3) return json({ error: 'Wait a minute before sending another test' }, 429);
        const result = await deliverToChannel(admin, ch, 'test', { message: 'Test delivery from CortIQ' });
        return json(result);
      }

      default:
        return json({ error: 'Unknown action' }, 400);
    }
  } catch (e) {
    console.error('[webhooks]', (e as Error).message);
    return json({ error: 'Internal error' }, 500);
  }
});
