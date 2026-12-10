// One-off sweep that seals or clears every plaintext secret left from before 20261231200004 and
// 20261231200009.
//
// The Edge Functions already seal a legacy value the first time they read it; this sweep handles
// rows nobody has read since (an idle GSC connection, a HubSpot site without traffic, an unused
// Anthropic key) so the final drop migration can run. Per row:
//   * a sealed value already exists  -> only clear the plaintext (the sealed one wins)
//   * no sealed value                -> seal the plaintext, store it, clear the plaintext
// companies.api_key needs no sealing (api_key_hash is backfilled in SQL), it is only cleared.
// Bing keys move from site_integrations.encrypted_credentials to site_secrets; company_integrations
// credentials + OAuth tokens are sealed together into secrets_sealed.
//
// Returns counts only. Never logs or returns a secret. Safe to run repeatedly: each run handles
// up to `limit` rows per kind and reports what is left.

import { isSealed, sealSecret } from './sealed-secret.ts';
import { GSC_TOKEN_PURPOSE } from './gsc-credentials.ts';
import { HUBSPOT_SECRET_PURPOSE } from './hubspot-secret.ts';
import { ANTHROPIC_KEY_PURPOSE } from './anthropic-key-store.ts';
import { BING_INTEGRATION_TYPE, BING_KEY_PURPOSE } from './bing-key.ts';
import { hasLegacySecrets, sealCompanyIntegrationSecrets } from './company-integration-secrets.ts';

// deno-lint-ignore no-explicit-any
type Supabase = any;

export interface SweepCounts {
  sealed: number;
  cleared: number;
  failed: number;
}

export interface SealLegacyReport {
  gsc: SweepCounts;
  hubspot: SweepCounts;
  anthropic: SweepCounts;
  account_keys: SweepCounts;
  bing: SweepCounts;
  company_integrations: SweepCounts;
}

const zero = (): SweepCounts => ({ sealed: 0, cleared: 0, failed: 0 });

async function sweepGsc(supabase: Supabase, keyB64: string, limit: number): Promise<SweepCounts> {
  const counts = zero();
  const { data, error } = await supabase
    .from('site_google_credentials')
    .select('id, refresh_token, refresh_token_sealed')
    .or('refresh_token.not.is.null,access_token.not.is.null')
    .limit(limit);
  if (error) throw new Error('could not read site_google_credentials');
  for (const row of data ?? []) {
    try {
      const update: Record<string, unknown> = { refresh_token: null, access_token: null };
      const sealing = !isSealed(row.refresh_token_sealed) && typeof row.refresh_token === 'string' && row.refresh_token;
      if (sealing) update.refresh_token_sealed = await sealSecret(row.refresh_token, GSC_TOKEN_PURPOSE, keyB64);
      else if (!isSealed(row.refresh_token_sealed)) {
        counts.failed++; // access token only, nothing to seal: leave it for a manual look
        continue;
      }
      const { error: upErr } = await supabase.from('site_google_credentials').update(update).eq('id', row.id);
      if (upErr) counts.failed++;
      else if (sealing) counts.sealed++;
      else counts.cleared++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}

async function sweepHubSpot(supabase: Supabase, keyB64: string, limit: number): Promise<SweepCounts> {
  const counts = zero();
  const { data, error } = await supabase
    .from('sites')
    .select('id, hubspot_webhook_secret')
    .not('hubspot_webhook_secret', 'is', null)
    .limit(limit);
  if (error) throw new Error('could not read sites');
  for (const row of data ?? []) {
    try {
      const { data: existing } = await supabase
        .from('site_secrets')
        .select('hubspot_webhook_secret_sealed')
        .eq('site_id', row.id)
        .maybeSingle();
      const hasSealed = isSealed(existing && !Array.isArray(existing) ? existing.hubspot_webhook_secret_sealed : null);
      if (!hasSealed) {
        const sealed = await sealSecret(row.hubspot_webhook_secret, HUBSPOT_SECRET_PURPOSE, keyB64);
        const { error: upErr } = await supabase
          .from('site_secrets')
          .upsert({ site_id: row.id, hubspot_webhook_secret_sealed: sealed, updated_at: new Date().toISOString() }, { onConflict: 'site_id' });
        if (upErr) {
          counts.failed++;
          continue;
        }
      }
      const { error: clrErr } = await supabase.from('sites').update({ hubspot_webhook_secret: null }).eq('id', row.id);
      if (clrErr) counts.failed++;
      else if (hasSealed) counts.cleared++;
      else counts.sealed++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}

async function sweepAnthropic(supabase: Supabase, keyB64: string, limit: number): Promise<SweepCounts> {
  const counts = zero();
  const { data, error } = await supabase
    .from('company_secrets')
    .select('company_id, anthropic_api_key, anthropic_api_key_sealed')
    .not('anthropic_api_key', 'is', null)
    .limit(limit);
  if (error) throw new Error('could not read company_secrets');
  for (const row of data ?? []) {
    try {
      const update: Record<string, unknown> = { anthropic_api_key: null };
      const sealing = !isSealed(row.anthropic_api_key_sealed);
      if (sealing) {
        update.anthropic_api_key_sealed = await sealSecret(row.anthropic_api_key, ANTHROPIC_KEY_PURPOSE, keyB64);
        update.anthropic_api_key_last4 = String(row.anthropic_api_key).slice(-4);
      }
      const { error: upErr } = await supabase.from('company_secrets').update(update).eq('company_id', row.company_id);
      if (upErr) counts.failed++;
      else if (sealing) counts.sealed++;
      else counts.cleared++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}

async function sweepAccountKeys(supabase: Supabase, limit: number): Promise<SweepCounts> {
  const counts = zero();
  // Only rows whose hash is in place; the trigger keeps the hash when api_key is set to null.
  const { data, error } = await supabase
    .from('companies')
    .select('id')
    .not('api_key', 'is', null)
    .not('api_key_hash', 'is', null)
    .limit(limit);
  if (error) throw new Error('could not read companies');
  for (const row of data ?? []) {
    const { error: upErr } = await supabase.from('companies').update({ api_key: null }).eq('id', row.id);
    if (upErr) counts.failed++;
    else counts.cleared++;
  }
  return counts;
}

async function sweepBing(supabase: Supabase, keyB64: string, limit: number): Promise<SweepCounts> {
  const counts = zero();
  const { data, error } = await supabase
    .from('site_integrations')
    .select('site_id, encrypted_credentials')
    .eq('integration_type', BING_INTEGRATION_TYPE)
    .not('encrypted_credentials', 'is', null)
    .limit(limit);
  if (error) throw new Error('could not read site_integrations');
  for (const row of data ?? []) {
    try {
      const { data: existing } = await supabase
        .from('site_secrets')
        .select('bing_api_key_sealed')
        .eq('site_id', row.site_id)
        .maybeSingle();
      const hasSealed = isSealed(existing && !Array.isArray(existing) ? existing.bing_api_key_sealed : null);
      if (!hasSealed) {
        const sealed = await sealSecret(row.encrypted_credentials, BING_KEY_PURPOSE, keyB64);
        const { error: upErr } = await supabase
          .from('site_secrets')
          .upsert({ site_id: row.site_id, bing_api_key_sealed: sealed, updated_at: new Date().toISOString() }, { onConflict: 'site_id' });
        if (upErr) {
          counts.failed++;
          continue;
        }
      }
      const { error: clrErr } = await supabase
        .from('site_integrations')
        .update({ encrypted_credentials: null })
        .eq('site_id', row.site_id)
        .eq('integration_type', BING_INTEGRATION_TYPE);
      if (clrErr) counts.failed++;
      else if (hasSealed) counts.cleared++;
      else counts.sealed++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}

async function sweepCompanyIntegrations(supabase: Supabase, keyB64: string, limit: number): Promise<SweepCounts> {
  const counts = zero();
  const { data, error } = await supabase
    .from('company_integrations')
    .select('id, credentials, oauth_access_token, oauth_refresh_token, secrets_sealed')
    .or('credentials.not.is.null,oauth_access_token.not.is.null,oauth_refresh_token.not.is.null')
    .limit(limit);
  if (error) throw new Error('could not read company_integrations');
  for (const row of data ?? []) {
    try {
      const clear = { credentials: null, oauth_access_token: null, oauth_refresh_token: null };
      const sealing = !isSealed(row.secrets_sealed) && hasLegacySecrets(row);
      const update: Record<string, unknown> = { ...clear };
      if (sealing) {
        update.secrets_sealed = await sealCompanyIntegrationSecrets({
          credentials: row.credentials && typeof row.credentials === 'object' ? row.credentials : {},
          oauth_access_token: row.oauth_access_token ?? null,
          oauth_refresh_token: row.oauth_refresh_token ?? null,
        }, keyB64);
      }
      const { error: upErr } = await supabase.from('company_integrations').update(update).eq('id', row.id);
      if (upErr) counts.failed++;
      else if (sealing) counts.sealed++;
      else counts.cleared++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}

/** Seals or clears up to `limit` legacy rows per kind. Throws before touching anything if the key is unusable. */
export async function sealLegacySecrets(supabase: Supabase, keyB64: string, limit = 500): Promise<SealLegacyReport> {
  // Fail fast on a missing or malformed key instead of counting every row as failed.
  await sealSecret('probe', GSC_TOKEN_PURPOSE, keyB64);
  return {
    gsc: await sweepGsc(supabase, keyB64, limit),
    hubspot: await sweepHubSpot(supabase, keyB64, limit),
    anthropic: await sweepAnthropic(supabase, keyB64, limit),
    account_keys: await sweepAccountKeys(supabase, limit),
    bing: await sweepBing(supabase, keyB64, limit),
    company_integrations: await sweepCompanyIntegrations(supabase, keyB64, limit),
  };
}

/** Constant-time string comparison for the service-role bearer check. */
export function timingSafeEqualString(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}
