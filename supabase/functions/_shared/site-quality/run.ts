// One step of a link check: plan the pages, or work through the queue for a while. A run takes many steps (cron, every
// minute), because it sends one request per second and host. The queue is in the database, so a step that dies loses
// nothing; the lease from claim_link_check() ends and the next step goes on.
import { cleanPath } from '../aggregate.js';
import { safeFetch } from '../safe-fetch.ts';
import type { Resolver } from '../safe-url.ts';
import type { SupabaseClient } from '../supabase.ts';
import { discoverPages } from '../tracking-check/pages.ts';
import { siteUrl } from '../uptime.ts';
import {
  displayUrl, extractLinks, judgeError, judgeResponse, LINK_UA, MAX_LINKS, MAX_PAGES, needsRetry, requestUrl, RETRY_AFTER_MS, robotsAllows, type Judgement,
} from './links.ts';

const GAP_MS = 1000;
const MAX_HOSTS = 6;
const BATCH = 120;
const MAX_AGE_MS = 24 * 3600_000;
export const SITEMAP_PATH = '/sitemap.xml';

export interface Run { run_id: string; site_id: string; domain: string; status: string; created_at: string }
export interface StepOptions { fetchImpl?: typeof fetch; resolve?: Resolver | null; budgetMs?: number; gapMs?: number; now?: () => number }
interface Target { url: string; host: string; is_page: boolean; attempts: number }

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');
const must = <T>(r: { data: T; error: unknown }, what: string): T => { if (r.error) throw new Error(`${what} failed`); return r.data; };

export async function runLinkStep(db: SupabaseClient, run: Run, o: StepOptions = {}): Promise<string> {
  const now = o.now ?? Date.now;
  const deadline = now() + (o.budgetMs ?? 45_000);
  const home = siteUrl(run.domain);
  if (!home) return await finish(db, run, 'failed', 'The site has no valid domain');

  if (run.status === 'queued') {
    const planned = await plan(db, run, home, o);
    if (planned === 0) return await finish(db, run, 'failed', 'No pages found: the site has no sitemap, no links on the home page and no measured pages');
    must(await db.from('site_quality_runs').update({ status: 'running', next_step_at: new Date(now()).toISOString() }).eq('id', run.run_id), 'run update');
    return 'planned';
  }

  const pending = must(await db.from('site_quality_targets').select('url, host, is_page, attempts').eq('run_id', run.run_id)
    .is('state', null).lte('not_before', new Date(now()).toISOString()).order('is_page', { ascending: false }).order('not_before').limit(BATCH), 'queue read') as Target[];
  const byHost = new Map<string, Target[]>();
  for (const t of pending) byHost.set(t.host, [...(byHost.get(t.host) ?? []), t]);
  const queue = [...byHost.values()];
  await Promise.all(Array.from({ length: Math.min(MAX_HOSTS, queue.length) }, async () => {
    for (let list = queue.shift(); list; list = queue.shift()) await workHost(db, run, home, list, deadline, o);
  }));

  const left = must(await db.from('site_quality_targets').select('not_before').eq('run_id', run.run_id).is('state', null).order('not_before').limit(1), 'queue read') as { not_before: string }[];
  if (left.length === 0) return await finish(db, run, 'done');
  if (now() - Date.parse(run.created_at) > MAX_AGE_MS) return await finish(db, run, 'partial', 'Stopped after 24 hours');
  const next = new Date(Math.max(now(), Date.parse(left[0].not_before))).toISOString();
  must(await db.from('site_quality_runs').update({ next_step_at: next }).eq('id', run.run_id), 'run update');
  return 'continues';
}

async function finish(db: SupabaseClient, run: Run, status: 'done' | 'partial' | 'failed', error: string | null = null) {
  must(await db.rpc('finish_link_check', { p_run_id: run.run_id, p_status: status, p_error: error }), 'finish');
  return status;
}

/** Home page, pages with open findings, the most viewed pages, then the sitemap; at most MAX_PAGES. */
async function plan(db: SupabaseClient, run: Run, home: string, o: StepOptions): Promise<number> {
  const site = bare(new URL(home).hostname);
  const [open, viewed, found] = await Promise.all([
    db.from('site_quality_findings').select('page_path').eq('site_id', run.site_id).is('resolved_at', null).limit(1000),
    db.rpc('link_check_page_views', { p_site_id: run.site_id }).limit(500),
    discoverPages(home, { fetchImpl: o.fetchImpl, resolve: o.resolve }),
  ]);
  const paths = [
    ...(must(open, 'findings read') as { page_path: string }[]).map((f) => f.page_path).filter((p) => p !== SITEMAP_PATH),
    // A measured path can hold a personal id; such a page is not opened.
    ...(must(viewed, 'page views read') as { path: string }[]).map((v) => v.path).filter((p) => p.startsWith('/') && cleanPath({ pathname: p }) === (p.length > 1 ? p.replace(/\/+$/, '') : p)),
  ];
  const sitemap = new Set(found.source === 'sitemap' ? found.urls : []);
  const seen = new Map<string, string>();
  for (const raw of [home, ...paths, ...found.urls]) {
    const url = requestUrl(raw, home);
    if (!url || bare(new URL(url).hostname) !== site) continue;
    const key = url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
    // The sitemap's own spelling wins over a path from the reports, which has lost its trailing slash.
    if (!seen.has(key) || sitemap.has(raw)) seen.set(key, url);
  }
  const pages = [...seen.values()].slice(0, MAX_PAGES);
  if (pages.length === 0) return 0;
  must(await db.from('site_quality_targets').upsert(pages.map((url) => ({
    run_id: run.run_id, url, display: displayUrl(url), host: new URL(url).host, is_page: true })), { onConflict: 'run_id,url', ignoreDuplicates: true }), 'plan');
  const listed = pages.filter((p) => sitemap.has(p)).map((url) => ({ url, display: displayUrl(url), host: new URL(url).host, text: 'Sitemap' }));
  if (listed.length) must(await db.rpc('add_link_check_links', { p_run_id: run.run_id, p_page_path: SITEMAP_PATH, p_links: listed, p_max: MAX_LINKS }), 'plan');
  must(await db.from('site_quality_runs').update({ pages_found: seen.size, pages_planned: pages.length }).eq('id', run.run_id), 'plan');
  return pages.length;
}

async function workHost(db: SupabaseClient, run: Run, home: string, list: Target[], deadline: number, o: StepOptions) {
  const now = o.now ?? Date.now;
  const gap = () => new Promise((r) => setTimeout(r, o.gapMs ?? GAP_MS));
  const get = (url: string, maxBytes: number) => safeFetch(url, {
    fetchImpl: o.fetchImpl, resolve: o.resolve, maxHops: 6, maxBytes, timeoutMs: 10_000, headers: () => ({ 'User-Agent': LINK_UA, Accept: 'text/html,*/*;q=0.8' }) });

  let robots = '';
  try {
    const r = await get(new URL('/robots.txt', list[0].url).toString(), 500_000);
    if (r.status === 200 && !/^\s*</.test(r.body)) robots = r.body;
  } catch { /* no robots.txt: nothing is disallowed */ }

  for (const t of list) {
    if (now() > deadline) return;
    await gap();
    const u = new URL(t.url);
    let verdict: Judgement, read = false;
    if (!robotsAllows(robots, u.pathname + u.search)) {
      verdict = { state: 'not_tested', reason: 'Not allowed by robots.txt', status: null };
    } else {
      try {
        const r = await get(t.url, t.is_page ? 2_000_000 : 64_000);
        verdict = judgeResponse(t.url, r);
        const inside = bare(new URL(r.finalUrl).hostname) === bare(new URL(home).hostname);
        if (t.is_page && inside && r.status === 200 && verdict.state !== 'unclear' && /html/i.test(r.headers.get('content-type') ?? '')) {
          must(await db.rpc('add_link_check_links', { p_run_id: run.run_id, p_page_path: u.pathname, p_links: extractLinks(r.body, r.finalUrl), p_max: MAX_LINKS }), 'links');
          read = !r.truncated;               // half a page cannot show that a link is gone
        }
      } catch (e) {
        if (e instanceof Error && e.message === 'links failed') throw e;
        verdict = judgeError(e);
      }
    }
    const attempts = t.attempts + 1;
    const again = needsRetry(verdict, attempts);
    must(await db.from('site_quality_targets').update({
      attempts, page_read: read, http_status: verdict.status, reason: verdict.reason, state: again ? null : verdict.state,
      ...(again ? { not_before: new Date(now() + RETRY_AFTER_MS).toISOString() } : {}),
    }).eq('run_id', run.run_id).eq('url', t.url), 'result');
  }
}
