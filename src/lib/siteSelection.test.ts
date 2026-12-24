import { expect, test } from 'vitest';
import { selectedAfterReload } from './siteSelection';

const a = { id: 'a', name: 'A' }, b = { id: 'b', name: 'B' };

test('the first load selects the first site', () => expect(selectedAfterReload([a, b], null)).toBe(a));
test('a reload keeps the site and takes its new values', () => {
  const fresh = { id: 'b', name: 'B2' };
  expect(selectedAfterReload([a, fresh], b)).toBe(fresh);
});
test('a deleted site is never left selected', () => {
  expect(selectedAfterReload([a], b)).toBe(a);
  expect(selectedAfterReload([], b)).toBeNull();
});
