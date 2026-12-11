import type { HeatmapPoint } from '@/types/dashboard';

// The tracker stores a click as grid_x/grid_y = percent (0–100) of the full document width/height
// (pageX / scrollWidth, pageY / scrollHeight), plus the raw page coordinates and the visitor's
// viewport. Positions here are therefore percentages of the whole page, matching a full-page
// screenshot drawn at its natural aspect ratio.

export interface HeatmapCell {
  /** Percent of page width, 0–100. */
  x: number;
  /** Percent of page height, 0–100. */
  y: number;
  count: number;
  /** Clicks in this cell that were inside the visitor's first screen. */
  aboveFold: number;
}

function percentPosition(p: HeatmapPoint): { x: number; y: number } | null {
  if (p.grid_x != null && p.grid_y != null) {
    return { x: clamp(p.grid_x), y: clamp(p.grid_y) };
  }
  return null;
}

function clamp(v: number): number {
  return Math.min(Math.max(Number(v) || 0, 0), 100);
}

/** A click is above the fold when it landed inside the visitor's own first screen. */
export function isAboveFold(p: HeatmapPoint): boolean | null {
  if (p.y_coordinate == null || !p.viewport_height) return null;
  return p.y_coordinate < p.viewport_height;
}

/** Sums rows per grid cell, busiest first. Rows without a grid position are left out. */
export function aggregateCells(points: HeatmapPoint[]): HeatmapCell[] {
  const cells = new Map<string, HeatmapCell>();
  for (const p of points) {
    const pos = percentPosition(p);
    if (!pos) continue;
    const key = `${pos.x},${pos.y}`;
    const n = Number(p.intensity) || 1;
    const cell = cells.get(key) ?? { x: pos.x, y: pos.y, count: 0, aboveFold: 0 };
    cell.count += n;
    if (isAboveFold(p)) cell.aboveFold += n;
    cells.set(key, cell);
  }
  return [...cells.values()].sort((a, b) => b.count - a.count);
}

export function foldShare(points: HeatmapPoint[]): { above: number; below: number; unknown: number } {
  let above = 0, below = 0, unknown = 0;
  for (const p of points) {
    const n = Number(p.intensity) || 1;
    const fold = isAboveFold(p);
    if (fold === null) unknown += n;
    else if (fold) above += n;
    else below += n;
  }
  return { above, below, unknown };
}

function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Page height in px for one click, from pageY and its share of the page (grid_y). */
function pageHeightPx(p: HeatmapPoint): number | null {
  // Clicks near the top give an unstable ratio; skip them.
  if (p.grid_y == null || p.grid_y < 10 || p.y_coordinate == null) return null;
  return p.y_coordinate / (p.grid_y / 100);
}

/** Typical first screen as a percent of the page height (where to draw the fold line). */
export function foldPercentOfPage(points: HeatmapPoint[]): number | null {
  const m = median(points.map((p) => {
    const h = pageHeightPx(p);
    return h && p.viewport_height ? (p.viewport_height / h) * 100 : 0;
  }));
  return m == null ? null : Math.min(m, 100);
}

/** Page height as a percent of page width, for drawing the canvas when there is no screenshot. */
export function pageAspectPercent(points: HeatmapPoint[]): number | null {
  return median(points.map((p) => {
    const h = pageHeightPx(p);
    return h && p.viewport_width ? (h / p.viewport_width) * 100 : 0;
  }));
}
