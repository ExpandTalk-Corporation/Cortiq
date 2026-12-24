// UA probe for the AI Visibility audit: fetch the audited page once per AI bot user agent and compare the
// answer with the audit's own fetch (the baseline). It shows a POSSIBLE CDN/WAF block, never proof:
// - the request comes from Supabase IPs with an imitated user agent, so it is not the real bot. Cloudflare
//   and other CDNs verify real bots by IP range and signature (Web Bot Auth) and may treat both differently;
// - a bot challenge, 401, 429, a timeout or a 5xx cannot be judged and is `inconclusive`, as in site-uptime;
// - `blocked` needs a baseline that loaded: if the audit's own fetch failed, every bot is `inconclusive`.
// The user agent carries CORTIQ_PROBE_MARKER so the site owner can tell the probe apart in their logs and
// CortIQ's own ingest paths drop it (ai-bot-registry.ts).
import { AI_BOT_REGISTRY, CORTIQ_PROBE_MARKER, type BotCategory } from '../ai-bot-registry.ts';
import type { safeFetch } from '../safe-fetch.ts';
import { isChallengePage } from '../challenge-page.ts';

export const UA_PROBE_VERSION = 2;

// Eight requests at once from one IP looked like a burst and drew 429s (version 1). Version 2 keeps at most
// PROBE_CONCURRENCY requests in flight and spaces their starts by PROBE_GAP_MS. Worst case with the 8 s timeout:
// 4 rounds x 8 s = 32 s, which geo-analyze runs next to its other fetches.
export const PROBE_CONCURRENCY = 2;
export const PROBE_GAP_MS = 400;

const SUFFIX = `${CORTIQ_PROBE_MARKER}/1.0 (+https://cortiq.se/)`;

// The user agent each vendor documents for the bot (keys are registry names, test-enforced). Search
// engines (Googlebot, Bingbot) are left out: sites verify them by reverse DNS, so an imitation says nothing.
export const PROBE_USER_AGENTS: Readonly<Record<string, string>> = {
  'OAI-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot',
  'ChatGPT-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
  'GPTBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.3; +https://openai.com/gptbot',
  'Claude-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
  'ClaudeBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  'PerplexityBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
  'Perplexity-User': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
  'CCBot': 'CCBot/2.0 (https://commoncrawl.org/faq/)',
};

export type ProbeStatus = 'allowed' | 'blocked' | 'inconclusive';
export type ProbeReason =
  | 'loaded' | 'refused' | 'block_page'
  | 'challenge' | 'auth_or_rate_limit' | 'server_error' | 'no_answer' | 'baseline_failed';

export interface ProbeResult {
  bot: string;
  category: BotCategory;
  status: ProbeStatus;
  reason: ProbeReason;
  httpStatus: number | null;
}

export interface UaProbe {
  version: number;
  /** The audit's own fetch (CortIQ user agent). */
  baseline: { httpStatus: number | null; ok: boolean };
  results: ProbeResult[];
  /** Fixed wording for the boundary; shown wherever the result is. */
  note: string;
}

export const UA_PROBE_NOTE =
  'Possible CDN/WAF block, not proof: CortIQ sent the bot\'s user agent from its own servers. Your CDN may verify ' +
  'the real bot by IP and signature and treat it differently. Challenges, 401, 429, timeouts and server errors are inconclusive.';

// A CDN's own block page (Cloudflare 1020 and its "you have been blocked" page). A challenge is not a block.
const BLOCK_PAGE = /Sorry, you have been blocked|error code: 1020|Access denied \| [^<]* used Cloudflare/i;

const isOk = (s: number | null) => s !== null && s >= 200 && s < 300;

/** One bot's verdict from its answer and the baseline. Pure; exported for tests. */
export function classifyProbe(httpStatus: number | null, body: string, baselineOk: boolean): { status: ProbeStatus; reason: ProbeReason } {
  if (httpStatus === null) return { status: 'inconclusive', reason: 'no_answer' };
  if (BLOCK_PAGE.test(body)) return baselineOk ? { status: 'blocked', reason: 'block_page' } : { status: 'inconclusive', reason: 'baseline_failed' };
  if (isChallengePage(httpStatus, body)) return { status: 'inconclusive', reason: 'challenge' };
  if (httpStatus === 401 || httpStatus === 429) return { status: 'inconclusive', reason: 'auth_or_rate_limit' };
  if (isOk(httpStatus)) return { status: 'allowed', reason: 'loaded' };
  if (httpStatus >= 500) return { status: 'inconclusive', reason: 'server_error' };
  if (httpStatus >= 400) return baselineOk ? { status: 'blocked', reason: 'refused' } : { status: 'inconclusive', reason: 'baseline_failed' };
  // A redirect left after the hop limit, or an odd status.
  return { status: 'inconclusive', reason: 'no_answer' };
}

const categoryOf = (bot: string): BotCategory => AI_BOT_REGISTRY.find((b) => b.name === bot)?.category ?? 'training';

/** Fetch `url` once per probe user agent, paced (see PROBE_CONCURRENCY). Never throws. */
export async function runUaProbe(
  url: string,
  baselineStatus: number | null | Promise<number | null>,
  // The caller's safeFetch (SSRF-guarded on every hop), passed in so the Edge Function and its tests share one.
  fetcher: typeof safeFetch,
  pacing: { concurrency?: number; gapMs?: number } = {},
): Promise<UaProbe> {
  const concurrency = Math.max(1, pacing.concurrency ?? PROBE_CONCURRENCY);
  const gapMs = Math.max(0, pacing.gapMs ?? PROBE_GAP_MS);
  const entries = Object.entries(PROBE_USER_AGENTS);
  const answers: { bot: string; httpStatus: number | null; body: string }[] = new Array(entries.length);
  let next = 0;
  let lastStart = 0;
  const worker = async () => {
    while (next < entries.length) {
      const i = next++;
      const [bot, ua] = entries[i];
      const wait = lastStart + gapMs - Date.now();
      lastStart = Math.max(Date.now(), lastStart + gapMs);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      let httpStatus: number | null = null;
      let body = '';
      try {
        // 200 kB is enough to see a challenge or block page; the content itself is not used.
        const res = await fetcher(url, { maxBytes: 200_000, timeoutMs: 8000, headers: () => ({ 'User-Agent': `${ua} ${SUFFIX}` }) });
        httpStatus = res.status;
        body = res.body;
      } catch { /* no answer: inconclusive */ }
      answers[i] = { bot, httpStatus, body };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
  const baseline = await baselineStatus;
  const baselineOk = isOk(baseline);
  const results = answers.map(({ bot, httpStatus, body }): ProbeResult =>
    ({ bot, category: categoryOf(bot), httpStatus, ...classifyProbe(httpStatus, body, baselineOk) }));
  return { version: UA_PROBE_VERSION, baseline: { httpStatus: baseline, ok: baselineOk }, results, note: UA_PROBE_NOTE };
}
