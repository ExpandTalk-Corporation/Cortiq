import { expect, it } from 'vitest';
import { anomalySentence } from './incidentCopy';

it('shows no exact count and no percentage below 5', () => {
  expect(anomalySentence({ series: 'form_completions', observed: 3, expected: { median: 20 } })).toBe('Form completions: fewer than 5, usually about 20');
  expect(anomalySentence({ series: 'form_completions', observed: 40, expected: { median: 2 } })).toBe('Form completions: 40, usually fewer than 5');
});
it('a real zero is shown as zero, larger counts get a percentage', () => {
  expect(anomalySentence({ series: 'form_completions', observed: 0, expected: { median: 20 } })).toBe('Form completions: 0, usually about 20 (-100%)');
  expect(anomalySentence({ series: 'page_views', observed: 1500, expected: { median: 1000 } })).toBe('Page views: 1,500, usually about 1,000 (+50%)');
});
