// ARD (agent resource discovery) manifest: where it is looked for and what a valid one holds.
// Lighthouse 13.5+ reads /.well-known/ard.json (audit "ard-schema"); /.well-known/ai-catalog.json is the
// older location and is still accepted. Required per entry: identifier (urn:air:…), displayName, type,
// url or data, and 2–5 representativeQueries. Pure: geo-analyze fetches, this file checks.

export const ARD_PATHS = ['/.well-known/ard.json', '/.well-known/ai-catalog.json'] as const;
export type ArdPath = (typeof ARD_PATHS)[number];

export interface AiCatalogCheck {
  present: boolean;
  valid: boolean;
  /** Where the manifest was found (null = at neither path). */
  path?: ArdPath | null;
  entries?: number;
  /** What is missing or wrong, one line each (up to eight). */
  issues?: string[];
}

const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim().length > 0;

/** Checks a parsed manifest against the required ARD fields. */
export function validateArd(json: unknown): { valid: boolean; entries: number; issues: string[] } {
  const issues: string[] = [];
  const entries = (json && typeof json === 'object' && Array.isArray((json as { entries?: unknown }).entries))
    ? (json as { entries: unknown[] }).entries
    : null;
  if (!entries) return { valid: false, entries: 0, issues: ['No "entries" array at the top level'] };
  if (!entries.length) issues.push('"entries" is empty');
  entries.forEach((raw, i) => {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const at = `entries[${i}]`;
    if (!nonEmpty(e.identifier)) issues.push(`${at}: no "identifier"`);
    else if (!String(e.identifier).startsWith('urn:air:')) issues.push(`${at}: "identifier" does not start with urn:air:`);
    if (!nonEmpty(e.displayName)) issues.push(`${at}: no "displayName"`);
    if (!nonEmpty(e.type)) issues.push(`${at}: no "type"`);
    if (!nonEmpty(e.url) && (e.data === undefined || e.data === null)) issues.push(`${at}: neither "url" nor "data"`);
    const q = e.representativeQueries;
    const n = Array.isArray(q) ? q.filter(nonEmpty).length : 0;
    if (n < 2 || n > 5) issues.push(`${at}: ${n} "representativeQueries" (2–5 required)`);
  });
  return { valid: issues.length === 0, entries: entries.length, issues: issues.slice(0, 8) };
}

/** A draft ard.json for the fix brief: structure only, every value the audit cannot know is a TODO. */
export function ardDraft(origin: string, resources: string[] = []): string {
  const host = new URL(origin).hostname;
  const urlIn = (line: string) => line.match(/\((https?:\/\/[^)\s]+)\)/)?.[1] ?? line.match(/https?:\/\/\S+/)?.[0] ?? null;
  const fromLlms = resources.map(urlIn).filter((u): u is string => !!u).slice(0, 3);
  const entry = (url: string | null, i: number) => ({
    identifier: `urn:air:${host}:TODO-verify-name-${i + 1}`,
    displayName: 'TODO: verify name of the API or MCP server',
    type: /mcp/i.test(url ?? '') ? 'application/mcp-server-card+json' : 'application/openapi+json',
    url: url ?? `${origin}/TODO-verify-path-to-spec`,
    description: 'TODO: verify one sentence on what an agent can do with it',
    representativeQueries: ['TODO: verify a question a user would ask an agent', 'TODO: verify a second question'],
  });
  const manifest = {
    specVersion: 'TODO: verify the ARD spec version you follow',
    host: { displayName: 'TODO: verify site or company name', identifier: `urn:air:${host}` },
    entries: (fromLlms.length ? fromLlms : [null]).map(entry),
  };
  return JSON.stringify(manifest, null, 2);
}
