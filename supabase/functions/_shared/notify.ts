/**
 * _shared/notify.ts — dispatch incident notifications to configured channels.
 *
 * Usage (in any edge function after creating a behavioral_incident):
 *
 *   import { dispatchNotifications } from '../_shared/notify.ts';
 *
 *   dispatchNotifications(supabase, siteId, incidentType, severity, details)
 *     .catch(e => console.warn('[fn] notify error:', e));
 *
 * Best-effort: errors are caught internally and logged, never thrown.
 * A delivery failure must never block the incident that triggered it.
 *
 * Supported channels: telegram, webhook (signed, SSRF-checked sender in webhook-dispatch.ts; the payload carries
 * only the fields in webhookData, never visitor identifiers).
 */

import { createClient } from './supabase.ts';
import { deliverToChannel } from './webhook-dispatch.ts';

type SupabaseClient = ReturnType<typeof createClient>;

const SEVERITY_EMOJI: Record<string, string> = {
  critical: '🔴',
  high:     '🟠',
  medium:   '🟡',
  low:      '🟢',
};

/**
 * Fetch all active notification channels for a site and dispatch in parallel.
 */
export async function dispatchNotifications(
  supabase: SupabaseClient,
  siteId: string,
  incidentType: string,
  severity: string,
  details: Record<string, unknown>,
): Promise<void> {
  const { data: channels, error } = await supabase
    .from('notification_channels')
    .select('id, channel, config, label')
    .eq('site_id', siteId)
    .eq('is_active', true);

  if (error) {
    console.warn('[notify] Could not load channels:', error.message);
    return;
  }
  if (!channels?.length) return;

  const message = formatMessage(incidentType, severity, details);

  await Promise.allSettled(
    channels.map(ch =>
      dispatch(supabase, ch.id, ch.channel, ch.config as Record<string, string>, message, siteId, incidentType, severity, details)
    )
  );
}

/** Webhook data for an incident: an allow-list, so IPs, referrers and token hashes never leave CortIQ. */
export function webhookData(severity: string, details: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { severity };
  for (const k of ['canary_type', 'ua_category', 'country']) {
    if (details[k] !== undefined && details[k] !== null) out[k] = details[k];
  }
  return out;
}

// ── Formatting ────────────────────────────────────────────────────────────────

function formatMessage(
  incidentType: string,
  severity: string,
  details: Record<string, unknown>,
): string {
  const emoji = SEVERITY_EMOJI[severity] ?? '⚪';
  const title = incidentType
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());

  const lines: string[] = [
    `${emoji} *CortIQ Alert — ${title}*`,
    `Severity: \`${severity}\``,
  ];

  for (const [k, v] of Object.entries(details)) {
    if (v === null || v === undefined) continue;
    // Skip internal keys unlikely to be meaningful to the user
    if (k === 'type') continue;
    const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    lines.push(`${label}: \`${v}\``);
  }

  return lines.join('\n');
}

// ── Dispatcher ────────────────────────────────────────────────────────────────

async function dispatch(
  supabase: SupabaseClient,
  channelId: string,
  channel: string,
  config: Record<string, string>,
  message: string,
  siteId: string,
  eventType: string,
  severity: string,
  details: Record<string, unknown>,
): Promise<void> {
  switch (channel) {
    case 'telegram':
      await sendTelegram(config.bot_token, config.chat_id, message);
      break;
    case 'webhook':
      if (eventType !== 'canary_hit') return; // only events listed in WEBHOOK_EVENTS are sent
      await deliverToChannel(supabase, { id: channelId, site_id: siteId, config }, 'canary.hit', webhookData(severity, details));
      break;
    // Future: case 'email': case 'slack':
    default:
      console.warn('[notify] Unknown channel type:', channel);
  }
}

// ── Telegram ──────────────────────────────────────────────────────────────────

async function sendTelegram(
  botToken: string,
  chatId: string,
  text: string,
): Promise<void> {
  if (!botToken || !chatId) {
    console.warn('[notify] Telegram config incomplete — skipping');
    return;
  }

  const res = await fetch(
    `https://api.telegram.org/bot${botToken}/sendMessage`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id:    chatId,
        text,
        parse_mode: 'Markdown',
      }),
    }
  );

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.warn(`[notify] Telegram error ${res.status}: ${body}`);
  }
}
