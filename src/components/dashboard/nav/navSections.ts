// src/components/dashboard/nav/navSections.ts
// Dashboard menu: sections with an icon (see DashboardSidebar). Values are the existing ?tab=
// values — never rename them.
export type NavItem = { value: string; label: string };
export type NavSection = { id: string; label: string; items: NavItem[] };

export const NAV_SECTIONS: NavSection[] = [
  { id: 'visitors', label: 'Visitors', items: [
    { value: 'overview', label: 'Overview' },
    { value: 'analytics', label: 'Analytics' },
    { value: 'realtime', label: 'Real-time' },
    { value: 'geolocation', label: 'Locations' },
    { value: 'cookiefree', label: 'Cookie-free' },
  ] },
  { id: 'acquisition', label: 'Acquisition', items: [
    { value: 'google-search', label: 'Google Search' },
    { value: 'social-media', label: 'Social media' },
    { value: 'campaigns', label: 'Campaigns' },
    { value: 'paid-ads', label: 'Ads' },
    { value: 'click-fraud', label: 'Click fraud' },
    // Left out of the menu until the site has a conversion (NEEDS_CONVERSIONS).
    { value: 'attribution', label: 'Attribution gap' },
  ] },
  { id: 'behavior', label: 'Behavior', items: [
    { value: 'navigation', label: 'Navigation flow' },
    { value: 'content-performance', label: 'Content' },
    { value: 'heatmap', label: 'Heatmaps' },
    { value: 'forms', label: 'Forms' },
  ] },
  { id: 'ai-agents', label: 'AI agents', items: [
    { value: 'ai', label: 'AI traffic' },
    { value: 'ai-bots', label: 'AI agents & crawlers' },
    { value: 'server-logs', label: 'Server-side measurement' },
    { value: 'ai-visibility', label: 'GEO / AI search' },
    { value: 'zero-click-risk', label: 'AI crawl exposure' },
    { value: 'agent-ops', label: 'Agent ops' },
  ] },
  { id: 'conversions', label: 'Conversions', items: [
    { value: 'conversion-goals', label: 'Goals' },
    { value: 'funnels', label: 'Funnels' },
    { value: 'user-ltv', label: 'Customer value' },
  ] },
  { id: 'reports', label: 'Reports', items: [
    { value: 'kpi', label: 'KPI dashboard' },
    { value: 'report-builder', label: 'Report builder' },
    { value: 'alerts', label: 'Measurement health' },
  ] },
];

export const SETTINGS_ITEMS: NavItem[] = [
  { value: 'setup', label: 'Setup & tracking script' },
  { value: 'site-quality', label: 'Site quality' },
  { value: 'consent', label: 'Consent & cookie banner' },
  { value: 'markets', label: 'Markets & legal rules' },
  { value: 'integrations', label: 'Integrations' },
  { value: 'cortiq-api', label: 'CortIQ API & MCP' },
  { value: 'api-keys', label: 'Third-party keys' },
  { value: 'gdpr', label: 'GDPR' },
  { value: 'notifications', label: 'Notifications' },
  { value: 'tag-manager', label: 'Tag manager' },
  { value: 'segments', label: 'Segments' },
  { value: 'utm-segments', label: 'UTM segments' },
  { value: 'ip-segments', label: 'Network segments' },
  { value: 'ecommerce', label: 'E-commerce' },
  { value: 'content-tracking', label: 'Content tracking' },
  { value: 'agent-macros', label: 'Agent macros' },
  { value: 'agent-registry', label: 'Agent registry' },
];

// Section and item label for a tab value — the header breadcrumb.
export function navLocation(value: string): { section: string; item: string } | null {
  for (const s of NAV_SECTIONS) {
    const item = s.items.find((i) => i.value === value);
    if (item) return { section: s.label, item: item.label };
  }
  const setting = SETTINGS_ITEMS.find((i) => i.value === value);
  return setting ? { section: 'Settings', item: setting.label } : null;
}

// Removed from the menu until they collect data (2026-10-15): nothing records sessions
// (no rrweb), visitors are never assigned an A/B variant, and web vitals aggregates, cohorts
// and segments have no writer. An old ?tab= link shows this message instead of an empty view.
export const HIDDEN_TABS: Record<string, string> = {
  'session-recording': 'Session recording is not available yet.',
  abtesting: 'A/B testing is not available yet.',
  'advanced-features': 'Web vitals and white label are not available yet.',
};

// Old ?tab= values that now open another tab. The Ads tab reads the original value to pick
// its source (paid-ads-server → CortIQ). kpi-catalog was merged into the KPI tab (2026-12-02).
export const TAB_ALIASES: Record<string, string> = {
  'paid-ads-server': 'paid-ads',
  'kpi-catalog': 'kpi',
};

// Menu items shown only once the site has data for them.
export const NEEDS_CONVERSIONS = new Set(['attribution']);

