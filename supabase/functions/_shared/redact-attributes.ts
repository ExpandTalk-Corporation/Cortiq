// Redacts credentials from OpenTelemetry span attributes before agent-telemetry stores them.
// OTLP exporters can capture headers or config (http.request.header.authorization,
// db.connection.password, x-api-key). A key is sensitive when one of its segments (camelCase
// split, lower-cased, split on . _ -) is in SENSITIVE_SEGMENTS, or 'api' is followed by 'key'.
// 'tokens' is not a segment match and 'token' followed by 'count' is a usage counter, so
// gen_ai.usage.input_tokens and llm.token_count.prompt stay. The value becomes
// 'sha256:' + hex so equal values can still be correlated. Migration 20261231200009 applies the
// same rule to stored rows (top-level keys); here nested objects are redacted too.

import { tokenHash } from './token-hash.ts';

export const SENSITIVE_SEGMENTS = [
  'authorization', 'apikey', 'token', 'secret', 'password', 'passwd', 'cookie', 'bearer',
  'credential', 'credentials',
] as const;

const SENSITIVE = new Set<string>(SENSITIVE_SEGMENTS);

export function isSensitiveAttribute(key: string): boolean {
  const parts = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[._-]+/);
  return parts.some((p, i) =>
    (SENSITIVE.has(p) && !(p === 'token' && /^counts?$/.test(parts[i + 1] ?? ''))) ||
    (p === 'api' && parts[i + 1] === 'key'));
}

export async function redactAttributes(attrs: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined) {
      out[key] = value;
    } else if (isSensitiveAttribute(key)) {
      out[key] = 'sha256:' + await tokenHash(typeof value === 'string' ? value : JSON.stringify(value));
    } else if (typeof value === 'object' && !Array.isArray(value)) {
      out[key] = await redactAttributes(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}
