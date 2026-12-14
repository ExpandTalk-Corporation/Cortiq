import type { ToolHandler } from '../types.ts';
import { windowOf } from './common.ts';
import { CATALOG } from '../catalog.ts';

export const cortiq_list_sites: ToolHandler = async (ctx) => {
  const site = await ctx.db.site();                      // fixes today's select of the non-existent sites.name
  // Picked explicitly rather than spread: the row must carry only these four fields regardless of
  // what the underlying query happens to return.
  return { sites: site ? [{ id: site.id, name: site.name, domain: site.domain, created_at: site.created_at }] : [] };
};

export const cortiq_describe_schema: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const { data, error } = await ctx.db.select('ai_search_traffic', 'ai_platform').gte('created_at', since).lt('created_at', until).limit(200);
  if (error) throw new Error('ai_search_traffic read failed');
  const aiPlatforms = [...new Set((data ?? []).map((r: Record<string, string>) => r.ai_platform).filter(Boolean))];
  return {
    site_id: ctx.siteId,
    tools: CATALOG.map((t) => ({ name: t.name, group: t.group, measures: t.description, data_classes: t.dataClasses })),
    privacy: 'Pages are returned as paths without query strings or fragments; identifying path segments are shown as :id. No session ids, element text or link labels are returned. Groups counted from fewer than 5 sessions or events are left out or shown as "<5".',
    ai_platforms_tracked_this_period: aiPlatforms,
    device_types: ['mobile', 'tablet', 'desktop'],
    note: 'Every tool is scoped to the site of your API key.',
    window: { since, until },
  };
};
