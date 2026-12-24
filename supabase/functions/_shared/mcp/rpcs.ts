// Database functions an MCP tool may reach (always through the per-request site client, never the service role).
// Row policies do not run inside a SECURITY DEFINER function, so each one listed here must check
// public.mcp_claim_site() itself; supabase/tests/database/mcp_claim_isolation.test.sql enforces it.
export const MCP_RPCS = ['get_funnel_report'] as const;
