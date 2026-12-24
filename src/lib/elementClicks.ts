// Clicks per page element from user_interactions. The tracker records clicks only: no impressions, hover
// or view time, so CTR, hover rate and an engagement score cannot be computed. No '@/' imports.

export interface InteractionRow {
  element_id: string | null;
  element_tag: string | null;
  interaction_type: string;
  page_views: { url: string } | null;
}

export interface ElementClicks { page: string; element: string; tag: string; clicks: number }

/** Tracker types that are clicks: nav_navigation, button_click, link_click, element_click. */
export const isClick = (type: string) => type === 'click' || type.endsWith('_click') || type === 'nav_navigation';

/** Most clicked first. */
export function countElementClicks(rows: InteractionRow[]): ElementClicks[] {
  const map = new Map<string, ElementClicks>();
  for (const r of rows) {
    if (!isClick(r.interaction_type)) continue;
    const page = r.page_views?.url ?? 'Unknown page';
    const tag = r.element_tag || 'element';
    const element = r.element_id || tag;
    const key = `${page}\n${element}\n${tag}`;
    const hit = map.get(key);
    if (hit) hit.clicks++; else map.set(key, { page, element, tag, clicks: 1 });
  }
  return [...map.values()].sort((a, b) => b.clicks - a.clicks);
}
