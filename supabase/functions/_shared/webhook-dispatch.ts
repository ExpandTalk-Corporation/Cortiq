// Delivers an event to a site's active webhook endpoints and logs each attempt in webhook_deliveries
// (service role only). Best effort: never throws, so a failing endpoint never blocks the caller.
import type { SupabaseClient } from './supabase.ts';
import { openSecret } from './sealed-secret.ts';
import { postWebhook, webhookEnvelope, type WebhookEvent, type WebhookResult } from './webhook-send.ts';

export interface WebhookChannel {
  id: string;
  site_id: string;
  config: { url?: string } | null;
}

export async function deliverToChannel(
  supabase: SupabaseClient,
  channel: WebhookChannel,
  event: WebhookEvent,
  data: Record<string, unknown>,
): Promise<WebhookResult> {
  const envelope = webhookEnvelope(event, channel.site_id, data, crypto.randomUUID(), new Date().toISOString());
  let result: WebhookResult;
  try {
    const { data: row } = await supabase
      .from('webhook_secrets').select('secret_sealed').eq('channel_id', channel.id).maybeSingle();
    if (!row?.secret_sealed) {
      result = { status: 'failed', httpStatus: null, error: 'no_secret' };
      console.warn('[webhooks] no secret for channel', channel.id);
    } else {
      const secret = await openSecret(row.secret_sealed, 'outgoing-webhook-secret');
      result = await postWebhook(channel.config?.url ?? '', secret, event, JSON.stringify(envelope));
    }
  } catch (e) {
    console.warn('[webhooks] delivery error', channel.id, (e as Error).message);
    result = { status: 'failed', httpStatus: null, error: 'network_error' };
  }

  const { error } = await supabase.from('webhook_deliveries').insert({
    channel_id: channel.id,
    site_id: channel.site_id,
    event_type: event,
    payload: envelope,
    status: result.status,
    http_status: result.httpStatus,
    error: result.error,
  });
  if (error) console.warn('[webhooks] could not log delivery:', error.message);
  return result;
}

/** Sends one event to every active webhook endpoint of the site. Returns how many deliveries succeeded. */
export async function dispatchWebhooks(
  supabase: SupabaseClient,
  siteId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
): Promise<number> {
  const { data: channels, error } = await supabase
    .from('notification_channels')
    .select('id, site_id, config')
    .eq('site_id', siteId)
    .eq('channel', 'webhook')
    .eq('is_active', true);
  if (error || !channels?.length) return 0;
  const results = await Promise.all(channels.map((c) => deliverToChannel(supabase, c as WebhookChannel, event, data)));
  return results.filter((r) => r.status === 'success').length;
}
