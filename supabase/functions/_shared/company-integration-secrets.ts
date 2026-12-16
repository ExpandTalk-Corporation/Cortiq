// company_integrations secrets: credentials (JSON) and OAuth access/refresh tokens, sealed
// together as one JSON document in company_integrations.secrets_sealed (AES-GCM under
// SECRETS_SEAL_KEY, purpose 'company-integration-secrets'). authenticated can SELECT only the
// non-secret columns (migration 20261231200009). No function reads these yet; a future
// integration opens them with openCompanyIntegrationSecrets after its own owner check.
// Never log the values.

import { openSecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const COMPANY_INTEGRATION_PURPOSE = 'company-integration-secrets' as const;

export interface CompanyIntegrationSecrets {
  credentials: Record<string, unknown>;
  oauth_access_token: string | null;
  oauth_refresh_token: string | null;
}

export async function sealCompanyIntegrationSecrets(
  secrets: CompanyIntegrationSecrets,
  keyB64: string = sealKeyFromEnv(),
): Promise<string> {
  return sealSecret(JSON.stringify(secrets), COMPANY_INTEGRATION_PURPOSE, keyB64);
}

export async function openCompanyIntegrationSecrets(
  sealed: string,
  keyB64: string = sealKeyFromEnv(),
): Promise<CompanyIntegrationSecrets> {
  return JSON.parse(await openSecret(sealed, COMPANY_INTEGRATION_PURPOSE, keyB64)) as CompanyIntegrationSecrets;
}
