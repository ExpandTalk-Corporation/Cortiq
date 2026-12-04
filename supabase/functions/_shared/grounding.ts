// Grounding checks for AI text that is not fully fact-tokenised (the AI assistant's free answers) and URL
// checks for every AI output. Numbers in an answer must appear in the data the model was given this turn,
// or be marked as an estimate; URLs must appear in that data or sit on the site's own domain. No imports:
// the Edge Functions and the tests import this file directly.

// ---------------------------------------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------------------------------------

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+/gi;
const MD_LINK_RE = /\[([^\]\n]{0,300})\]\((https?:\/\/[^\s)]+)\)/gi;
// Bare domains such as "example.com/page" — only common TLD shapes, to keep "e.g." and file names out.
const BARE_DOMAIN_RE = /(?<![\w@/.-])((?:[a-z0-9-]+\.)+(?:com|net|org|io|ai|se|no|dk|fi|de|uk|co|app|dev|info|biz|eu|us|nu)(?:\/[^\s<>"'`)\]]*)?)(?![\w-])/gi;

export const URL_REMOVED = '[link removed: not in your data]';

const trimUrl = (u: string) => u.replace(/[.,;:!?]+$/, '');

export function hostOf(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return u.hostname.toLowerCase().replace(/^www\./, '') || null;
  } catch { return null; }
}

function normaliseUrl(u: string): string {
  try {
    const url = new URL(trimUrl(u));
    url.hash = '';
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '');
    return `${host}${path}${url.search}`;
  } catch { return trimUrl(u).toLowerCase(); }
}

export function extractUrls(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => trimUrl(m[0]));
}

/** Every http(s) URL inside any string of a JSON-like value (tool results, prompt input). */
export function collectUrls(value: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 12 || value == null) return out;
  if (typeof value === 'string') { for (const u of extractUrls(value)) out.add(normaliseUrl(u)); return out; }
  if (Array.isArray(value)) { for (const v of value) collectUrls(v, out, depth + 1); return out; }
  if (typeof value === 'object') { for (const v of Object.values(value as Record<string, unknown>)) collectUrls(v, out, depth + 1); }
  return out;
}

export interface UrlAllowList { urls: Set<string>; hosts: Set<string> }

export function urlAllowList(sources: unknown[], hosts: (string | null | undefined)[] = []): UrlAllowList {
  const urls = new Set<string>();
  for (const s of sources) collectUrls(s, urls);
  const hostSet = new Set<string>();
  for (const h of hosts) { const host = h ? hostOf(h) : null; if (host) hostSet.add(host); }
  return { urls, hosts: hostSet };
}

export function isAllowedUrl(url: string, allow: UrlAllowList): boolean {
  const host = hostOf(url);
  if (host && [...allow.hosts].some((h) => host === h || host.endsWith(`.${h}`))) return true;
  return allow.urls.has(normaliseUrl(/^https?:\/\//i.test(url) ? url : `https://${url}`));
}

/**
 * Removes URLs the model could not have taken from its input. A markdown link keeps its text; a bare URL
 * or domain is replaced with URL_REMOVED. Returns the removed URLs for logging.
 */
export function stripUnknownUrls(text: string, allow: UrlAllowList): { text: string; removed: string[] } {
  const removed: string[] = [];
  let out = text.replace(MD_LINK_RE, (whole, label: string, url: string) => {
    if (isAllowedUrl(url, allow)) return whole;
    removed.push(trimUrl(url));
    return label.trim() || URL_REMOVED;
  });
  out = out.replace(URL_RE, (whole) => {
    const url = trimUrl(whole);
    if (isAllowedUrl(url, allow)) return whole;
    removed.push(url);
    return URL_REMOVED + whole.slice(url.length);
  });
  out = out.replace(BARE_DOMAIN_RE, (whole) => {
    const url = trimUrl(whole);
    if (isAllowedUrl(url, allow)) return whole;
    removed.push(url);
    return URL_REMOVED + whole.slice(url.length);
  });
  return { text: out, removed };
}

// ---------------------------------------------------------------------------------------------------------
// Numbers in free text
// ---------------------------------------------------------------------------------------------------------

/** Numbers up to this size (not percentages) are counting words ("top 5", "3 pages") and never checked. */
export const SMALL_INTEGER = 10;

// [estimate marker] digits (groups of three split by comma or space, or plain) [. or , decimals] [suffix]
const NUMBER_RE = /(?<![\p{L}\p{Nd}_/.,:])(?<![\p{L}\p{Nd}]-)(≈\s?|~\s?|(?:about|approximately|approx\.|roughly|around|ca\.|cirka|ungefär|uppskattningsvis)\s)?(\d{1,3}(?:[,\u00a0\u202f ]\d{3})+(?!\d)|\d+)(?:[.,](\d+))?(\s?%|\s?[kKM](?![\p{L}\p{Nd}]))?(?![\p{L}\p{Nd}_]|[.,]\d)/giu;

export interface AnswerNumber { raw: string; index: number; end: number; value: number; decimals: number; percent: boolean; scale: number; estimate: boolean }

/** Text with URLs, `/paths` and inline code masked so their digits are not read as claims. */
function maskNonClaims(text: string): string {
  const blank = (m: string) => ' '.repeat(m.length);
  return text
    .replace(URL_RE, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/(^|\s)\/[^\s]*/g, (m) => blank(m));
}

export function answerNumbers(text: string): AnswerNumber[] {
  const masked = maskNonClaims(text);
  const out: AnswerNumber[] = [];
  for (const m of masked.matchAll(NUMBER_RE)) {
    const [whole, marker, intPart, dec, suffixRaw] = m;
    const suffix = (suffixRaw ?? '').trim();
    out.push({
      raw: whole.trim(), index: m.index!, end: m.index! + whole.length,
      value: Number(`${intPart.replace(/[,\u00a0\u202f ]/g, '')}${dec ? `.${dec}` : ''}`),
      decimals: dec?.length ?? 0,
      percent: suffix === '%',
      scale: suffix.toLowerCase() === 'k' ? 1e3 : suffix === 'M' ? 1e6 : 1,
      estimate: Boolean(marker),
    });
  }
  return out;
}

/** Every number in a JSON-like value: numeric fields plus digit runs inside strings (dates, labels). */
export function collectNumbers(value: unknown, out: Set<number> = new Set(), depth = 0): Set<number> {
  if (depth > 12 || value == null) return out;
  if (typeof value === 'number') { if (Number.isFinite(value)) out.add(Math.abs(value)); return out; }
  if (typeof value === 'string') {
    for (const m of value.matchAll(/\d+(?:[.,]\d+)?/g)) {
      const n = Number(m[0].replace(',', '.'));
      if (Number.isFinite(n)) out.add(n);
      const int = Number(m[0].replace(/[.,]\d+$/, ''));
      if (Number.isFinite(int)) out.add(int);
    }
    return out;
  }
  if (Array.isArray(value)) { for (const v of value) collectNumbers(v, out, depth + 1); return out; }
  if (typeof value === 'object') { for (const v of Object.values(value as Record<string, unknown>)) collectNumbers(v, out, depth + 1); }
  return out;
}

function supported(n: AnswerNumber, allowed: number[]): boolean {
  const claimed = n.value * n.scale;
  if (n.scale > 1) return allowed.some((v) => v > 0 && Math.abs(v - claimed) / v <= 0.05);
  const tol = 0.5 * 10 ** -n.decimals + 1e-9;
  return allowed.some((v) => {
    if (Math.abs(v - n.value) <= tol) return true;
    // a ratio in the data (0.125) shown as a percentage (12.5 %)
    if (n.percent && v <= 1 && Math.abs(v * 100 - n.value) <= tol) return true;
    // rounding to fewer decimals than shown would hide (12.46 -> "12.5", 1234.6 -> "1,235")
    return Math.abs(Math.round(v * 10 ** n.decimals) / 10 ** n.decimals - n.value) <= tol;
  });
}

export interface NumberCheck { ok: boolean; unsupported: AnswerNumber[] }

/**
 * Numbers in `text` must be in `allowed` (the turn's tool results and the user's own message), be a small
 * counting word, or carry an estimate marker (≈, ~, "about" …).
 */
export function checkAnswerNumbers(text: string, allowed: Iterable<number>): NumberCheck {
  const pool = [...new Set(allowed)];
  const unsupported = answerNumbers(text).filter((n) =>
    !n.estimate
    && !(n.value <= SMALL_INTEGER && n.decimals === 0 && !n.percent && n.scale === 1)
    && !supported(n, pool));
  return { ok: unsupported.length === 0, unsupported };
}

export const UNVERIFIED_MARK = ' [unverified]';

/** Appends UNVERIFIED_MARK after each unsupported number so the reader sees it is not from their data. */
export function markUnverified(text: string, unsupported: AnswerNumber[]): string {
  let out = text;
  for (const n of [...unsupported].sort((a, b) => b.end - a.end)) {
    const end = n.index + text.slice(n.index, n.end).trimEnd().length;
    out = out.slice(0, end) + UNVERIFIED_MARK + out.slice(end);
  }
  return out;
}

/** The system-prompt block for answers that quote tool data in free text. */
export const FREE_TEXT_GROUNDING_RULES = [
  'Grounding rules (enforced by a checker after you answer):',
  '- Every number you state must come from a tool result in this conversation turn or from the user\'s own message. Quote it as it appears in the data.',
  '- If you compute or estimate a number (a difference, a share, a projection), mark it with "≈" (for example "≈12 %") and say how you got it.',
  '- Earlier assistant replies in the history are not facts: if you need a number from them, fetch it again with a tool.',
  '- Only link to URLs that appear in tool results or are on the site\'s own domain. Never invent a URL, a source, a study or a benchmark.',
  '- If the data does not answer the question, say so instead of guessing.',
].join('\n');

// ---------------------------------------------------------------------------------------------------------
// Validate, retry once, drop
// ---------------------------------------------------------------------------------------------------------

export interface CheckResult { ok: boolean; errors: string[]; factIds: string[] }
export interface Checked<T> { item: T; result: CheckResult }

/**
 * The rule every fact-citing generator follows: items that pass are kept; if any fail, the model gets one
 * retry with the errors, and passing retry items fill the gap (no duplicate keys). Whatever still fails is
 * dropped and returned in `rejected`, so the caller can record it (agent_runs.data_snapshot.rejected).
 */
export async function keepValid<T>(
  items: T[],
  check: (item: T) => CheckResult,
  retry: (errors: string[]) => Promise<T[]>,
  key: (item: T) => string,
  limit = Number.POSITIVE_INFINITY,
): Promise<{ accepted: Checked<T>[]; rejected: Checked<T>[]; retried: boolean; retryError: string | null }> {
  const first = items.map((item) => ({ item, result: check(item) }));
  const accepted = first.filter((c) => c.result.ok).slice(0, limit);
  let rejected = first.filter((c) => !c.result.ok);
  if (!rejected.length) return { accepted, rejected, retried: false, retryError: null };
  const errors = first.flatMap((c, n) => c.result.errors.map((e) => `Item ${n + 1}: ${e}`));
  let retryError: string | null = null;
  try {
    const second = (await retry(errors)).map((item) => ({ item, result: check(item) }));
    const keys = new Set(accepted.map((c) => key(c.item).toLowerCase()));
    const stillBad: Checked<T>[] = [];
    let recovered = 0;
    for (const c of second) {
      if (!c.result.ok) { stillBad.push(c); continue; }
      const k = key(c.item).toLowerCase();
      if (keys.has(k) || accepted.length >= limit) continue;
      keys.add(k);
      accepted.push(c);
      recovered++;
    }
    // The first-pass failures that no retry item replaced stay rejected, plus retry items that failed.
    // One entry per key: an item that failed twice is recorded once, with its retry version.
    const byKey = new Map<string, Checked<T>>();
    for (const c of [...rejected.slice(Math.min(recovered, rejected.length)), ...stillBad]) {
      const k = key(c.item).toLowerCase();
      if (!keys.has(k)) { byKey.delete(k); byKey.set(k, c); }
    }
    rejected = [...byKey.values()];
  } catch (err) {
    retryError = err instanceof Error ? err.message : String(err);
  }
  return { accepted, rejected, retried: true, retryError };
}

// ---------------------------------------------------------------------------------------------------------
// Free-text answers (the AI assistant)
// ---------------------------------------------------------------------------------------------------------

export interface ChatTurn { role: 'user' | 'assistant'; content: string }

export const HISTORY_MAX_TURNS = 10;
export const HISTORY_MAX_CHARS = 4000;
export const UNTRUSTED_REPLY_PREFIX =
  '[Earlier assistant reply, as sent back by the browser. Not verified data: fetch any number again with a tool.]\n';

/**
 * Client-sent history is untrusted: only string turns with a user/assistant role are kept, each capped in
 * length, assistant turns are labelled as unverified, consecutive same-role turns are merged and the result
 * starts with a user turn (as the Messages API requires). Tool blocks or other shapes from the client are
 * dropped, so the browser cannot inject a fake tool result.
 */
export function sanitizeHistory(history: unknown, maxTurns = HISTORY_MAX_TURNS, maxChars = HISTORY_MAX_CHARS): ChatTurn[] {
  if (!Array.isArray(history)) return [];
  const turns: ChatTurn[] = [];
  for (const raw of history.slice(-maxTurns * 2)) {
    if (!raw || typeof raw !== 'object') continue;
    const { role, content } = raw as { role?: unknown; content?: unknown };
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue;
    const text = content.trim().slice(0, maxChars);
    if (!text) continue;
    const body = role === 'assistant' ? UNTRUSTED_REPLY_PREFIX + text : text;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += `\n\n${role === 'assistant' ? text : body}`;
    else turns.push({ role, content: body });
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();
  let kept = turns.slice(-maxTurns);
  while (kept.length && kept[0].role !== 'user') kept = kept.slice(1);
  // The new user message follows, so the history must end with an assistant turn.
  if (kept.length && kept[kept.length - 1].role === 'user') kept = kept.slice(0, -1);
  return kept;
}

/** Day spans of every `{since, until}` window in the tool results ("the last 7 days"). */
export function windowDaySpans(value: unknown, out: Set<number> = new Set(), depth = 0): Set<number> {
  if (depth > 12 || !value || typeof value !== 'object') return out;
  if (Array.isArray(value)) { for (const v of value) windowDaySpans(v, out, depth + 1); return out; }
  const o = value as Record<string, unknown>;
  if (typeof o.since === 'string' && typeof o.until === 'string') {
    const days = (Date.parse(o.until) - Date.parse(o.since)) / 86_400_000;
    if (Number.isFinite(days) && days > 0) { out.add(Math.round(days)); out.add(Math.floor(days)); out.add(Math.ceil(days)); }
  }
  for (const v of Object.values(o)) windowDaySpans(v, out, depth + 1);
  return out;
}

export interface GroundedAnswer { text: string; unverifiedNumbers: string[]; removedUrls: string[] }

/**
 * Post-check of a free answer: numbers not found in this turn's tool results or the user's message (and
 * not marked as estimates) get UNVERIFIED_MARK; URLs not in the tool results and not on the site's host
 * are replaced with URL_REMOVED.
 */
export function groundAnswer(text: string, ctx: { toolResults: unknown[]; userMessage: string; siteUrl?: string | null }): GroundedAnswer {
  const stripped = stripUnknownUrls(text, urlAllowList(ctx.toolResults, [ctx.siteUrl]));
  const allowed = collectNumbers(ctx.toolResults);
  collectNumbers(ctx.userMessage, allowed);
  for (const d of windowDaySpans(ctx.toolResults)) allowed.add(d);
  const check = checkAnswerNumbers(stripped.text, allowed);
  return {
    text: check.ok ? stripped.text : markUnverified(stripped.text, check.unsupported),
    unverifiedNumbers: check.unsupported.map((n) => n.raw),
    removedUrls: stripped.removed,
  };
}
