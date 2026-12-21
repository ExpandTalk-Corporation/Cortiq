// The production entry bundle (`/assets/index-<hash>.js`) names the build: a new deploy changes the hash.
// A dashboard tab left open across an FTP keeps running the old code until it reloads.

const ENTRY_RE = /\/assets\/(index-[A-Za-z0-9_-]+\.js)/;

/** The entry bundle file name referenced by an HTML document, or null (dev server, no build). */
export function entryBundle(html: string): string | null {
  return html.match(ENTRY_RE)?.[1] ?? null;
}

/** True only when both builds are known and differ; an unknown side never asks for a reload. */
export function isNewBuild(current: string | null, served: string | null): boolean {
  return current !== null && served !== null && current !== served;
}
