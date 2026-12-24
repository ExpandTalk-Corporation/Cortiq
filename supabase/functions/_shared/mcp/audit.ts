// One row per tools/call (spec §5.4). No arguments or output are stored. A failed insert is logged, never thrown:
// the call already happened and the caller's answer must not depend on the audit store.
// M2: rate_limited rows get rate_window from a trigger (20261229000001) and a unique index on (api_key_id,
// rate_window), so ON CONFLICT DO NOTHING keeps one such row per key and hour. Other outcomes never conflict.
import type { AuditDetail, DbClient, Permission } from './types.ts';

export type AuditOutcome = 'ok' | 'denied_permission' | 'denied_site' | 'denied_mint' | 'rate_limited' | 'rate_limit_unavailable'
  | 'invalid_input' | 'error';

export interface AuditRow extends AuditDetail {
  api_key_id: string;
  site_id: string;            // always the principal's own site
  tool: string;
  permission: Permission | null;
  outcome: AuditOutcome;
  cost_units: number;
  duration_ms?: number;
  rows_returned?: number;
  bytes_returned?: number;
}

export async function recordToolCall(client: DbClient, row: AuditRow): Promise<void> {
  try {
    const { error } = await client.from('mcp_tool_calls')
      .upsert(row, { onConflict: 'api_key_id,rate_window', ignoreDuplicates: true });
    if (error) console.error('mcp audit insert failed');
  } catch {
    console.error('mcp audit insert failed');
  }
}
