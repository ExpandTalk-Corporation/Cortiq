/** The selected site after the list was reloaded: the same site with fresh values, else the first in the list. */
export function selectedAfterReload<T extends { id: string }>(sites: readonly T[], current: T | null): T | null {
  return sites.find((s) => s.id === current?.id) ?? sites[0] ?? null;
}
