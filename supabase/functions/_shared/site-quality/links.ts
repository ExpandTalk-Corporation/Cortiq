// Link check, pure part (spec 2026-12-24-site-quality-checks-design.md): read the links of a page, judge an answer,
// read robots.txt. Links that JavaScript adds after load are not in the HTML and are not seen; the UI says so.
import { looksIdentifying } from '../aggregate.js';
import { CHALLENGE } from '../uptime.ts';

export const LINK_UA = 'CortIQ-LinkCheck/1.0 (+https://cortiq.se/)';
const UA_TOKEN = 'cortiq-linkcheck';
// Defaults until limits per plan are decided.
export const MAX_PAGES = 200;
export const MAX_LINKS = 2000;
export const RETRY_AFTER_MS = 10 * 60_000;
const MAX_LINKS_PER_PAGE = 500;

export type LinkState = 'ok' | 'broken' | 'server_error' | 'redirect_chain' | 'insecure' | 'unclear' | 'not_tested';
export interface PageLink { url: string; display: string; host: string; text: string }
export interface Judgement { state: LinkState; reason: string | null; status: number | null }

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (all, d, x, n) => {
  if (n) return entities[n.toLowerCase()] ?? all;
  const code = d ? Number(d) : parseInt(x, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** What is stored and shown: no fragment, and no query value that looks like an email, an id or a token. */
export function displayUrl(raw: string): string {
  const u = new URL(raw);
  for (const [k, v] of [...u.searchParams]) if (looksIdentifying(v)) u.searchParams.set(k, 'masked');
  u.hash = '';
  return u.toString().slice(0, 1000);
}

/** The key two links share when they ask the server for the same thing. */
export function requestUrl(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    u.hash = '';
    const s = u.toString();
    return s.length <= 2000 ? s : null;
  } catch { return null; }
}

/** <a href> in the served HTML. Tags are found with indexOf and cut to a fixed length, so a hostile page stays linear. */
export function extractLinks(html: string, pageUrl: string): PageLink[] {
  const clean = dropBlocks(html);
  const attr = (tag: string, name: string) => {
    const m = tag.match(new RegExp(`\\s${name}\\s{0,5}=\\s{0,5}(?:"([^"]{0,4000})"|'([^']{0,4000})'|([^\\s"'>]{1,4000}))`, 'i'));
    return m ? decode((m[1] ?? m[2] ?? m[3]).trim()) : null;
  };
  const baseAt = clean.search(/<base\s/i);
  const baseTag = baseAt < 0 ? null : clean.slice(baseAt, baseAt + 2000).split('>', 1)[0] + '>';
  const base = (baseTag && requestUrl(attr(baseTag, 'href') ?? '', pageUrl)) || pageUrl;
  const out = new Map<string, PageLink>();
  const open = /<a\s/gi;
  for (let m = open.exec(clean); m; m = open.exec(clean)) {
    const end = clean.indexOf('>', m.index);
    if (end < 0) break;
    open.lastIndex = end;
    const tag = clean.slice(m.index, Math.min(end + 1, m.index + 8000));
    const href = attr(tag, 'href');
    if (!href || href.startsWith('#')) continue;
    const url = requestUrl(href, base);
    if (!url || out.has(url)) continue;
    const inner = clean.slice(end + 1, end + 1001).split(/<\/a/i, 1)[0];
    const text = decode(inner.replace(/<[^>]{0,1000}>?/g, ' ')).replace(/\s+/g, ' ').trim()
      || decode(attr(tag, 'aria-label') ?? inner.match(/\salt="([^"]{1,200})"/i)?.[1] ?? '');
    out.set(url, { url, display: displayUrl(url), host: new URL(url).host, text: looksIdentifying(text) ? '' : text.slice(0, 80) });
    if (out.size >= MAX_LINKS_PER_PAGE) break;
  }
  return [...out.values()];
}

/** Removes comments, scripts, styles and templates in one pass. */
function dropBlocks(html: string): string {
  const ends: Record<string, string> = { '<!--': '-->', '<script': '</script', '<style': '</style', '<template': '</template' };
  const lower = html.toLowerCase();
  let out = '', pos = 0;
  for (const m of lower.matchAll(/<!--|<script\b|<style\b|<template\b/g)) {
    if (m.index < pos) continue;
    out += html.slice(pos, m.index);
    const end = lower.indexOf(ends[m[0]], m.index + m[0].length);
    if (end < 0) return out;                 // never closed: a browser reads nothing after it either
    pos = end + ends[m[0]].length;
  }
  return out + html.slice(pos);
}

export function judgeResponse(url: string, r: { status: number; hops: unknown[]; body: string }): Judgement {
  const j = (state: LinkState, reason: string | null): Judgement => ({ state, reason, status: r.status });
  if (r.status === 404 || r.status === 410) return j('broken', r.status === 404 ? 'Page not found' : 'Page removed');
  if (CHALLENGE.test(r.body)) return j('unclear', 'The site answers with a bot check');
  if (r.status >= 500 && r.status !== 999) return j('server_error', 'The server answered with an error');
  if (r.status === 401) return j('unclear', 'Needs a login');
  if (r.status === 403 || r.status === 429 || r.status === 999) return j('unclear', 'The site refuses automatic checks');
  if (r.status < 200 || r.status >= 400) return j('unclear', `Unexpected answer (HTTP ${r.status})`);
  const redirects = r.hops.length - 1;
  if (redirects >= 2) return j('redirect_chain', `${redirects} redirects before the page opens`);
  if (url.startsWith('http://')) return j('insecure', 'The link uses http, not https');
  return j('ok', null);
}

export function judgeError(e: unknown): Judgement {
  const name = e instanceof Error ? e.name : '', msg = e instanceof Error ? `${e.message} ${(e.cause as Error | undefined)?.message ?? ''}` : '';
  const j = (state: LinkState, reason: string): Judgement => ({ state, reason, status: null });
  if (/Too many redirects/.test(msg)) return j('redirect_chain', 'The redirects never reach a page');
  if (/Blocked host|Invalid URL|Only http|Credentials in URL/.test(msg)) return j('not_tested', 'Address not allowed');
  if (/dns error|failed to lookup|ENOTFOUND|no such host|name or service not known/i.test(msg)) return j('broken', 'The domain name does not exist');
  if (name === 'TimeoutError' || name === 'AbortError') return j('unclear', 'No answer in time');
  return j('unclear', 'No connection');
}

/** Broken and server errors need a second look at least ten minutes later. */
export const needsRetry = (j: Judgement, attempts: number) => attempts < 2 && (j.state === 'broken' || j.state === 'server_error');

/** robots.txt (RFC 9309): our own group if there is one, else *; the longest matching rule wins, allow on a tie. */
export function robotsAllows(txt: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let open = false;
  for (const line of txt.slice(0, 500_000).split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      if (!open) groups.push({ agents: [], rules: [] });
      groups[groups.length - 1].agents.push(m[2].toLowerCase());
      open = true;
    } else {
      open = false;
      if (groups.length && m[2]) groups[groups.length - 1].rules.push({ allow: key === 'allow', path: m[2] });
    }
  }
  const own = groups.filter((g) => g.agents.includes(UA_TOKEN));
  const rules = (own.length ? own : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  let best = -1, allowed = true;
  for (const r of rules) {
    if (r.path.length < best || !matches(r.path, path)) continue;
    if (r.path.length > best || r.allow) allowed = r.allow;
    best = r.path.length;
  }
  return allowed;
}

/** `*` and a final `$`, without a regular expression: robots.txt is someone else's text. */
function matches(rule: string, path: string): boolean {
  const end = rule.endsWith('$');
  const parts = (end ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (end && i === parts.length - 1) return path.length - parts[i].length >= pos && path.endsWith(parts[i]);
    const at = path.indexOf(parts[i], pos);
    if (at < 0) return false;
    pos = at + parts[i].length;
  }
  return !end || pos === path.length;
}
