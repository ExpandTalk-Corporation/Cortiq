// Tool metadata — the single source for tools/list, permissions, cost, docs and the dashboard list.
// No handler imports here: scripts/gen-mcp-docs.mjs imports this file directly.
import type { ObjectSchema, PropSchema, ToolMeta } from './types.ts';

// Days are the site's report time zone (Setup → Site settings; UTC unless changed): a date is local midnight.
const DATE: PropSchema = { type: 'string', format: 'date', description: 'YYYY-MM-DD (site time zone)' };
const WINDOW = { since: { ...DATE, description: 'YYYY-MM-DD in the site time zone, default 7 days ago' }, until: { ...DATE, description: 'YYYY-MM-DD in the site time zone, exclusive, default tomorrow (through today)' } };
const LIMIT: PropSchema = { type: 'integer', minimum: 1, maximum: 500, description: 'Max rows (default 15)' };
const PATH: PropSchema = { type: 'string', maxLength: 512, description: 'URL or path prefix' };
const DEVICE: PropSchema = { type: 'string', enum: ['desktop', 'mobile', 'tablet'] };

function schema(properties: Record<string, PropSchema>, required: string[] = []): ObjectSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}
function tool(t: Omit<ToolMeta, 'permission' | 'costUnits' | 'status'> & Partial<Pick<ToolMeta, 'costUnits' | 'status'>>): ToolMeta {
  return Object.freeze({ permission: 'analytics:read', costUnits: 1, status: 'live', ...t });
}

export const CATALOG: readonly ToolMeta[] = Object.freeze([
  tool({ name: 'cortiq_list_sites', title: 'List sites', group: 'Sites & Schema', dataClasses: ['schema'], tables: ['sites'],
    description: 'The site this API key belongs to: id, name, domain, created_at.', inputSchema: schema({}) }),
  tool({ name: 'cortiq_describe_schema', title: 'Describe data', group: 'Sites & Schema', dataClasses: ['schema'], tables: ['ai_search_traffic'],
    description: 'What each tool measures, the dimensions it returns and which AI platforms were seen in the window. Call first.',
    inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_sessions_summary', title: 'Sessions summary', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions', 'page_views'],
    description: 'Headline stats: total sessions, unique visitors, average session duration (seconds), total pageviews, overall bounce rate. The first tool to call for any period comparison.',
    inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_daily_visitors', title: 'Daily visitors', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions'],
    description: 'Session count per day in the site report time zone (returned as time_zone) over the window. Use for trend lines and day-over-day comparison.',
    inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_bounce_rate', title: 'Bounce rate', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions'],
    description: 'Site-wide bounce rate: total_sessions, bounces (single-page sessions), bounce_rate_pct. THE most-watched operator metric. Always include when comparing two periods.',
    inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_top_pages', title: 'Top pages', group: 'Traffic Baseline', dataClasses: ['aggregate', 'paths'], tables: ['page_views'],
    description: 'Most viewed URLs with pageview count and unique session count. Sorted by views descending. Use url_prefix to scope to a section.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT, url_prefix: PATH }) }),
  tool({ name: 'cortiq_top_sources', title: 'Top sources', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['page_views'],
    description: 'Top traffic referrers — where visitors come from. Includes direct, search, social, and AI platforms. Returns source with pageview and unique visitor counts.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_top_entry_pages', title: 'Top entry pages', group: 'Traffic Baseline', dataClasses: ['aggregate', 'paths'], tables: ['tracking_sessions', 'page_views'],
    description: 'Landing pages with per-page session count and bounce rate. Use to find which entry points lose visitors immediately.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_top_exit_pages', title: 'Top exit pages', group: 'Traffic Baseline', dataClasses: ['aggregate', 'paths'], tables: ['page_views'],
    description: 'Pages where sessions ended. High exit rates on non-terminal pages signal content or UX problems.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_pageviews_by_device', title: 'Page views by device', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions'],
    description: 'Pageviews and unique visitors grouped by device type (mobile, tablet, desktop) with percentage breakdown.',
    inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_avg_engagement_time', title: 'Engagement time', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['page_views'],
    description: 'Per-URL engagement: page views and average time on page (ms), measured between two page views in the same visit. null = not measured. Sorted by traffic volume. Filter by url_prefix for specific sections.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT, url_prefix: PATH }) }),
  tool({ name: 'cortiq_click_counts', title: 'Click counts', group: 'Engagement & Behavior', dataClasses: ['aggregate'], tables: ['tracking_sessions', 'user_interactions'],
    description: 'Aggregate click counts grouped by HTML element (tag + CSS classes). Shows which UI elements receive the most interaction.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_heatmap_grid', title: 'Heatmap grid', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['heatmap_data'],
    description: 'Viewport-normalized click heatmap (0–100 scale) for a specific URL. Returns (vx_pct, vy_pct, clicks) rows. Use to identify focal points and click concentration on a page.',
    inputSchema: schema({ ...WINDOW, url: PATH, device_type: DEVICE }, ['url']) }),
  tool({ name: 'cortiq_top_rage_clicks', title: 'Rage clicks', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['behavioral_incidents'],
    description: 'Pages with rage-click incidents (3+ rapid clicks within 1500ms on the same element). Identifies UX friction by page — pages that look interactive but are not.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_top_outbound', title: 'Outbound links', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['link_click_counts'],
    description: 'Most-clicked outbound link targets (host + path, identifying segments masked) from the daily link click counter. Link labels are not returned.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_web_vitals', title: 'Web vitals', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['web_vitals'],
    description: 'Google Core Web Vitals per URL: LCP (Largest Contentful Paint) average and p75, CLS average. Good LCP < 2500ms, good CLS < 0.1.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_form_analytics', title: 'Form analytics', group: 'Forms & Funnels', dataClasses: ['aggregate'], tables: ['form_sessions'],
    description: 'Form performance: starts, completions, abandonment rate, average completion time. Identify which forms have conversion problems.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_funnel_completion', title: 'Funnel completion', group: 'Forms & Funnels', dataClasses: ['aggregate'], tables: ['funnels'],
    description: 'Saved funnels: visits per step, step conversion and drop-off, counted from visits with consent within the same visit. Call without funnel_id to list the saved funnels and their steps, then with funnel_id for the report. Also returns how many visits were measured per page view and are not included.',
    inputSchema: schema({ ...WINDOW, funnel_id: { type: 'string', format: 'uuid', description: 'A funnel_id from the list call' } }) }),
  tool({ name: 'cortiq_ai_agent_traffic', title: 'AI agent traffic', group: 'AI-Native', dataClasses: ['aggregate', 'paths'], tables: ['ai_search_traffic'],
    description: 'UNIQUE TO CORTIQ — Traffic from AI agents: ChatGPT Browser, Perplexity, Claude, Gemini, Copilot, and more. Returns sessions, bounce rate, avg duration, avg pages/session, and conversion rate per AI platform. Use to understand how AI agents engage with your site vs each other.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_ai_bot_analysis', title: 'AI bot analysis', group: 'AI-Native', dataClasses: ['bot_traffic', 'paths'], tables: ['ai_bot_traffic'],
    description: 'UNIQUE TO CORTIQ — Bot intelligence: detects headless browsers, crawlers, and automation tools. Returns bot name, type, JS execution capability, probe signals, and threat level. Use to understand non-human traffic quality and security posture.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_ai_agent_journey', title: 'AI agent journey', group: 'AI-Native', dataClasses: ['aggregate', 'paths'], tables: ['ai_agent_journey_steps', 'ai_agent_sessions'],
    description: 'UNIQUE TO CORTIQ — Top pages and content sections visited by AI agents. Shows what content AI agents consume most. Crucial for GEO (Generative Engine Optimization) strategy — high AI visits = citation potential.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_ai_vs_human', title: 'AI vs human', group: 'AI-Native', dataClasses: ['aggregate'], tables: ['ai_search_traffic', 'tracking_sessions'],
    description: 'UNIQUE TO CORTIQ — Side-by-side comparison of AI agent traffic vs human visitors: session count, avg duration, bounce rate, pages/session, conversion rate. Use to understand behavioral differences between AI and human traffic.',
    inputSchema: schema(WINDOW) }),
]);
