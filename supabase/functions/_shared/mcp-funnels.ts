// MCP tool cortiq_funnel_completion. The MCP server authenticates with an API key (no user JWT), so it uses the
// service-role funnel_report_core with the site id resolved from the key. Funnel engine spec §5.

const DAY = 86_400_000;

/** MCP windows are [since, until) dates or timestamps; the report takes inclusive dates. */
export function mcpDateRange(since: string, until: string): { from: string; to: string } {
  const from = new Date(since).toISOString().slice(0, 10);
  const to = new Date(Date.parse(until) - 1).toISOString().slice(0, 10);
  return { from, to };
}

// deno-lint-ignore no-explicit-any
export async function funnelCompletion(client: any, siteId: string, input: { since: string; until: string; funnel_id?: string }) {
  if (!input.funnel_id) {
    const { data, error } = await client
      .from('funnels')
      .select('id, funnel_name, steps')
      .eq('site_id', siteId)
      .eq('is_active', true)
      .order('created_at');
    if (error) throw new Error(error.message);
    return {
      funnels: (data ?? []).map((f: { id: string; funnel_name: string; steps: { name: string }[] }) => ({
        funnel_id: f.id, name: f.funnel_name, steps: (f.steps ?? []).map((s) => s.name),
      })),
      note: 'Pass funnel_id to get visits per step, conversion and drop-off for visits with consent, within the same visit.',
    };
  }
  const { from, to } = mcpDateRange(input.since, input.until);
  if (Date.parse(to) < Date.parse(from)) return { error: 'until must be after since' };
  if ((Date.parse(to) - Date.parse(from)) / DAY > 366) return { error: 'the window may cover at most 366 days' };
  const { data, error } = await client.rpc('funnel_report_core', {
    p_site_id: siteId, p_funnel_id: input.funnel_id, p_from: from, p_to: to,
  });
  if (error?.code === 'P0002' || error?.code === '22P02') return { error: 'funnel not found for this site' };
  if (error) throw new Error(error.message);
  return { report: data, window: { from, to } };
}
