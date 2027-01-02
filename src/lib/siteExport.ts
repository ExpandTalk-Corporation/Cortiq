// The owner's export of a site's visitor-level data. Every table is read to its last row through
// export_site_rows() (owner check in SQL, rows in id order), or the export fails: a partial file is never
// presented as a full one. No '@/' imports: tests import this file directly.

/** Same list as EXPORT_TABLES in the export_site_rows migration (test). */
export const EXPORT_TABLES = [
  'tracking_sessions', 'page_views', 'user_interactions', 'heatmap_data', 'tracking_events', 'session_events',
  'form_sessions', 'form_field_interactions', 'ecommerce_events', 'conversion_events', 'unified_visitors',
  'visitor_events', 'visitor_session_links', 'user_identities', 'cookie_consents', 'consent_validations',
  'session_consent_signals', 'ai_search_traffic', 'ai_bot_traffic', 'ai_agent_sessions', 'ai_agent_journey_steps',
  'web_vitals', 'scroll_depth', 'content_interactions', 'session_recordings', 'media_events',
  'media_progress_points', 'ab_test_assignments', 'event_debug_log', 'detected_cookies',
] as const;

export const NOT_INCLUDED = [
  'Daily totals without visitor data (aggregate measurement, link clicks, reports)',
  'Self-reported source per conversion (shown only as totals in the dashboard)',
  'Settings, keys and data imported from Google and other services',
];

export const EXPORT_PAGE_SIZE = 1000;

interface ExportPage { rows: unknown[]; last: string | null; exists: boolean }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: unknown }> };

export interface SiteExport {
  /** JSON text in pieces, ready for `new Blob(parts)`: a large site never becomes one string. */
  parts: string[];
  counts: Record<string, number>;
  total: number;
}

export async function buildSiteExport(
  client: Client, siteId: string,
  { now = new Date(), onTable }: { now?: Date; onTable?: (table: string, done: number, of: number) => void } = {},
): Promise<SiteExport> {
  const parts = [`{"site_id":${JSON.stringify(siteId)},"export_date":${JSON.stringify(now.toISOString())},"data":{`];
  const counts: Record<string, number> = {};
  let total = 0;
  for (const [i, table] of EXPORT_TABLES.entries()) {
    onTable?.(table, i, EXPORT_TABLES.length);
    parts.push(`${i ? ',' : ''}\n${JSON.stringify(table)}:[`);
    let after: string | null = null;
    let n = 0;
    for (;;) {
      const { data, error } = await client.rpc('export_site_rows', {
        p_site_id: siteId, p_table: table, p_after: after, p_limit: EXPORT_PAGE_SIZE,
      });
      if (error) throw error;
      const page = data as ExportPage | null;
      if (!page || !Array.isArray(page.rows)) throw new Error(`No answer for ${table}`);
      if (page.rows.length) parts.push((n ? ',\n' : '\n') + page.rows.map((r) => JSON.stringify(r)).join(',\n'));
      n += page.rows.length;
      if (page.rows.length < EXPORT_PAGE_SIZE) break;
      if (!page.last || page.last === after) throw new Error(`The export of ${table} did not move on`);
      after = page.last;
    }
    parts.push(']');
    counts[table] = n;
    total += n;
  }
  parts.push(`\n},"row_counts":${JSON.stringify(counts)},"not_included":${JSON.stringify(NOT_INCLUDED)}}`);
  return { parts, counts, total };
}
