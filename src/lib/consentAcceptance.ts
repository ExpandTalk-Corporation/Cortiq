// Banner acceptance — shared by ConsentImpact, the CMP dashboard and pixel readiness. Exact counts in
// the database: reading rows stopped at 1,000 (or at a smaller limit) and gave a share of the newest
// answers. No '@/' imports: the client is passed in so the foundation tests can call it directly.

export interface ConsentStats {
  total: number;
  analytics: number;
  marketing: number;
  /** Neither analytics nor marketing accepted. */
  rejected: number;
  last24h: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function count(query: any): Promise<number> {
  const { count: n, error } = await query;
  if (error) throw error;
  // A head request answers without a body, so a missing count is a failed read, not zero answers.
  if (typeof n !== 'number') throw new Error('The database returned no count');
  return n;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const answers = (client: any, siteId: string) =>
  client.from('cookie_consents').select('id', { count: 'exact', head: true }).eq('site_id', siteId);

/** Share of banner answers since `sinceIso` that granted analytics, or null when nobody has answered. Throws on a database error. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchAnalyticsAcceptance(client: any, siteId: string, sinceIso: string): Promise<number | null> {
  const [total, granted] = await Promise.all([
    count(answers(client, siteId).gte('created_at', sinceIso)),
    count(answers(client, siteId).gte('created_at', sinceIso).contains('consent_types', { analytics: true })),
  ]);
  return total > 0 ? granted / total : null;
}

/** All stored banner answers for the site. Throws on a database error. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchConsentStats(client: any, siteId: string, now: Date = new Date()): Promise<ConsentStats> {
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const [total, analytics, marketing, both, last24h] = await Promise.all([
    count(answers(client, siteId)),
    count(answers(client, siteId).contains('consent_types', { analytics: true })),
    count(answers(client, siteId).contains('consent_types', { marketing: true })),
    count(answers(client, siteId).contains('consent_types', { analytics: true, marketing: true })),
    count(answers(client, siteId).gte('created_at', dayAgo)),
  ]);
  return { total, analytics, marketing, rejected: Math.max(0, total - analytics - marketing + both), last24h };
}

export interface ConsentBreakdown { total: number; acceptedAll: number; rejectedAll: number; partial: number }

const ALL_YES = { analytics: true, marketing: true, preferences: true };

/** Every stored banner answer, split into all, none and some. Throws on a database error. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchConsentBreakdown(client: any, siteId: string): Promise<ConsentBreakdown> {
  const [total, acceptedAll, anyYes] = await Promise.all([
    count(answers(client, siteId)),
    count(answers(client, siteId).contains('consent_types', ALL_YES)),
    count(answers(client, siteId).or(Object.keys(ALL_YES).map((k) => `consent_types->>${k}.eq.true`).join(','))),
  ]);
  return { total, acceptedAll, rejectedAll: Math.max(0, total - anyYes), partial: Math.max(0, anyYes - acceptedAll) };
}
