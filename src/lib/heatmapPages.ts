// Heatmap tab helpers without Supabase imports (unit-testable).
/** Home page ("/" with any host, query or hash) when listed, else the first (most clicked) page. */
export function defaultHeatmapUrl(pages: { url: string }[]): string {
  const home = pages.find((p) => /^(https?:\/\/[^/]+)?\/?([?#].*)?$/i.test(p.url));
  return (home ?? pages[0]).url;
}
