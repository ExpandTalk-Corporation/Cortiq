// Report copy for the AI Visibility site mode, shared by geo-analyze, the fix brief and the dashboard. No imports,
// so the dashboard bundle never pulls in the fetch code that site-sample.ts uses.

export type SampleSource = 'sitemap' | 'links' | 'none';

export type NotAuditedReason = 'time_budget' | 'fetch_failed' | 'http_status';

export interface AuditScope {
  mode: 'site';
  source: SampleSource;
  from: string | null;
  partial: boolean;
  /** URLs found in the sitemap files read (or links on the home page). */
  urlsFound: number;
  audited: string[];
  notAudited: Array<{ url: string; reason: NotAuditedReason; status?: number }>;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const SOURCE_PHRASE: Record<SampleSource, string> = {
  sitemap: 'the XML sitemap',
  links: 'links on the home page (no sitemap found)',
  none: 'the home page only (no sitemap or links found)',
};

export const SOURCE_LABEL: Record<SampleSource, string> = {
  sitemap: 'XML sitemap',
  links: 'Home page links',
  none: 'Home page only',
};

export const NOT_AUDITED_LABEL: Record<NotAuditedReason, string> = {
  time_budget: 'not audited (time budget)',
  fetch_failed: 'not audited (fetch failed)',
  http_status: 'not audited (HTTP error)',
};

/** True for audits stored by the site mode; older audits are single-URL and have no scope. */
export function isSiteScope(scope: unknown): scope is AuditScope {
  return !!scope && typeof scope === 'object' && (scope as { mode?: unknown }).mode === 'site'
    && Array.isArray((scope as { audited?: unknown }).audited)
    && Array.isArray((scope as { notAudited?: unknown }).notAudited);
}

/** The scope line for a site audit; never claims more than the sampled pages. */
export function siteScopeLine(scope: AuditScope): string {
  const reasons = { time_budget: 'time budget', fetch_failed: 'fetch failed', http_status: 'HTTP error' } as const;
  const skipped = Object.entries(scope.notAudited.reduce<Record<string, number>>((acc, n) => ((acc[n.reason] = (acc[n.reason] ?? 0) + 1), acc), {}))
    .map(([r, n]) => `${n} ${reasons[r as NotAuditedReason]}`).join(', ');
  const found = scope.source === 'none' ? '' : ` (${scope.partial ? 'at least ' : ''}${plural(scope.urlsFound, 'URL')} found)`;
  return `Scope: ${plural(scope.audited.length, 'page')} audited, sampled by section from ${SOURCE_PHRASE[scope.source]}${found}` +
    `${scope.notAudited.length ? `; ${scope.notAudited.length} not audited (${skipped})` : ''}. ` +
    'Page checks cover the sampled pages only, and figures for pages not sampled are estimates. ' +
    'robots.txt, llms.txt and the ARD manifest (/.well-known/ard.json) are site-wide files; the scores are the home page\'s.';
}

const escapeHost = (h: string) => h.replace(/\./g, '\\.');

/**
 * Apache rule that sends the other host to the canonical one and keeps the path and query string. The variant
 * (www-canonical or apex-canonical) follows the host that answers 200.
 */
export function htaccessRedirectRule(canonical: string): string {
  const u = new URL(canonical);
  const other = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
  const variant = u.hostname.startsWith('www.') ? 'www is canonical' : 'the bare domain is canonical';
  return [
    `# ${variant}: send ${other} to ${u.host} and keep the path and query string`,
    'RewriteEngine On',
    `RewriteCond %{HTTP_HOST} ^${escapeHost(other)}$ [NC]`,
    `RewriteRule ^ ${u.protocol}//${u.host}%{REQUEST_URI} [R=301,L]`,
  ].join('\n');
}

export const REDIRECT_HOSTING_NOTE =
  'The rule only works when the domain points at the same hosting as the site (DNS A/AAAA or CNAME). A redirect ' +
  'made by the domain registrar\'s own forwarding service ignores .htaccess: change it in the registrar\'s settings ' +
  'to keep the path, or point the domain at the hosting and use the rule.';
