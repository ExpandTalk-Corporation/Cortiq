import { describe, it, expect } from 'vitest';
import { aggregateCells, foldShare, foldPercentOfPage, isAboveFold, pageAspectPercent } from './heatmapGeometry';
import type { HeatmapPoint } from '@/types/dashboard';

// A 1900 x 4000 px page in a 1900 x 950 window: the first screen is the top 23.75 %.
const click = (x: number, y: number, extra: Partial<HeatmapPoint> = {}): HeatmapPoint => ({
  x_coordinate: x,
  y_coordinate: y,
  grid_x: Math.round((x / 1900) * 100),
  grid_y: Math.round((y / 4000) * 100),
  viewport_width: 1900,
  viewport_height: 950,
  intensity: 1,
  interaction_type: 'click',
  device_type: 'desktop',
  ...extra,
} as HeatmapPoint);

describe('heatmapGeometry', () => {
  it('places clicks at their percent of the whole page, not a 50-cell grid', () => {
    const [cell] = aggregateCells([click(950, 2000)]);
    expect(cell.x).toBe(50);
    expect(cell.y).toBe(50);
  });

  it('sums clicks that share a cell, busiest first', () => {
    const cells = aggregateCells([click(950, 2000), click(951, 2001), click(100, 100)]);
    expect(cells).toHaveLength(2);
    expect(cells[0].count).toBe(2);
    expect(cells[1].count).toBe(1);
  });

  it('skips rows without a grid position', () => {
    expect(aggregateCells([click(10, 10, { grid_x: undefined, grid_y: undefined })])).toEqual([]);
  });

  it('decides the fold from the visitor\'s own window', () => {
    expect(isAboveFold(click(10, 900))).toBe(true);
    expect(isAboveFold(click(10, 1200))).toBe(false);
    expect(isAboveFold(click(10, 10, { viewport_height: undefined }))).toBeNull();
    expect(foldShare([click(10, 100), click(10, 2000), click(10, 3000)])).toEqual({ above: 1, below: 2, unknown: 0 });
  });

  it('estimates the fold line and page shape from the clicks', () => {
    const points = [click(10, 1000), click(10, 2000), click(10, 3600), click(10, 50)];
    expect(foldPercentOfPage(points)).toBeCloseTo(23.75, 0);
    expect(pageAspectPercent(points)).toBeCloseTo((4000 / 1900) * 100, 0);
    expect(foldPercentOfPage([click(10, 50)])).toBeNull();
  });
});
