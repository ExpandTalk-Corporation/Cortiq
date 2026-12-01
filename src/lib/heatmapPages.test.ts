import { describe, it, expect } from 'vitest';
import { defaultHeatmapUrl } from './heatmapPages';

describe('defaultHeatmapUrl', () => {
  it('prefers the home page over the most clicked page', () => {
    const pages = [{ url: 'https://cortiq.se/tracking-check/new' }, { url: 'https://cortiq.se/' }];
    expect(defaultHeatmapUrl(pages)).toBe('https://cortiq.se/');
  });
  it('accepts a home page without trailing slash or with a query', () => {
    expect(defaultHeatmapUrl([{ url: '/x' }, { url: 'https://a.se' }])).toBe('https://a.se');
    expect(defaultHeatmapUrl([{ url: '/x' }, { url: 'https://a.se/?utm_source=x' }])).toBe('https://a.se/?utm_source=x');
  });
  it('falls back to the first page', () => {
    expect(defaultHeatmapUrl([{ url: 'https://a.se/pricing/' }, { url: 'https://a.se/docs/' }])).toBe('https://a.se/pricing/');
  });
});
