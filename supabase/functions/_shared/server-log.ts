// Parses and counts web server access logs in memory (import-server-logs). No I/O. IP addresses and User-Agents are
// used only to count distinct visitors while the file is read; the result holds neither.
import { classifyAgent } from './agent-ontology.ts';
import { browserAndOs } from './user-agent.js';

export type LogFormat = 'combined' | 'json' | 'csv';
export interface LogEntry {
  timestamp: Date; ip: string; method: string; url: string; status: number;
  referrer?: string; userAgent?: string; loadTime?: number;
  /** The request carried Sec-GPC: 1 (an objection by automated means, GDPR art. 21(5)). */
  gpc?: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** '10/Jan/2026:13:55:36 +0100' → Date; null when it is not a valid moment (no time zone = unknown moment). */
export function parseClfDate(raw: string): Date | null {
  const m = raw.match(/^(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (!m || month < 0) return null;
  const local = Date.UTC(+m[3], month, +m[1], +m[4], +m[5], +m[6]);
  if (new Date(local).getUTCDate() !== +m[1]) return null;   // 31/Feb
  return new Date(local - (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) * 60_000);
}

function entry(e: { timestamp: Date | null; method: unknown; url: unknown; status: unknown; ip: unknown } & Pick<LogEntry, 'referrer' | 'userAgent' | 'loadTime' | 'gpc'>): LogEntry | null {
  const status = Number(e.status);
  if (!e.timestamp || Number.isNaN(e.timestamp.getTime()) || typeof e.url !== 'string' || !e.url || !Number.isInteger(status) || status < 100 || status > 599) return null;
  return { ...e, timestamp: e.timestamp, url: e.url, status, method: String(e.method ?? '').toUpperCase(), ip: String(e.ip ?? '') };
}
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' && v !== '-' ? v : undefined);

function parseCombined(line: string): LogEntry | null {
  const m = line.match(/^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) \S+(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?/);
  return m && entry({ timestamp: parseClfDate(m[2]), ip: m[1], method: m[3], url: m[4], status: m[5], referrer: text(m[6]), userAgent: text(m[7]) });
}

function parseJson(line: string): LogEntry | null {
  try {
    const log = JSON.parse(line);
    if (!log || typeof log !== 'object') return null;
    const load = Number(log.load_time ?? log.loadTime ?? NaN);
    return entry({
      timestamp: log.timestamp == null ? null : new Date(log.timestamp), ip: log.ip, method: log.method, url: log.url, status: log.status,
      referrer: text(log.referrer), userAgent: text(log.user_agent ?? log.userAgent),
      loadTime: Number.isFinite(load) && load > 0 ? load : undefined,
      gpc: log.gpc === true || String(log.sec_gpc ?? log.secGpc ?? '') === '1',
    });
  } catch {
    return null;
  }
}

export function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (line[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cell); cell = ''; } else cell += c;
  }
  out.push(cell);
  return out.map((v) => v.trim());
}
const CSV_COLUMNS = ['timestamp', 'ip', 'method', 'url', 'status', 'referrer', 'user_agent'];

/** The part of a URL that names a page: no query string (it can hold personal data), no fragment, no host. */
export const logPath = (url: string): string => {
  const path = url.replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0] || '/';
  return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
};
const ASSET = /\.(?:css|js|mjs|map|json|xml|txt|ico|png|jpe?g|gif|svg|webp|avif|woff2?|ttf|otf|eot|mp4|webm|mp3|pdf|zip|gz|wasm|webmanifest)$/i;

function deviceType(ua: string | undefined): string {
  if (!ua) return 'unknown';
  if (/ipad|tablet|android(?!.*mobile)/i.test(ua)) return 'tablet';
  return /mobile|iphone|android/i.test(ua) ? 'mobile' : 'desktop';
}
function referrerHost(raw: string | undefined): string {
  try { return raw ? new URL(raw).hostname.toLowerCase() : ''; } catch { return ''; }
}

export interface LogRow {
  date: string; url: string; device_type: string; browser: string; referrer_domain: string;
  page_views: number; unique_visitors: number; load_time_sum: number; load_time_samples: number;
  status_2xx: number; status_3xx: number; status_4xx: number; status_5xx: number;
}
export interface LogTotals { total_lines: number; processed_lines: number; failed_lines: number; objected_lines: number; bot_lines: number; asset_lines: number }

/** Counts a whole file. `dayOf` gives the site's local day. A page view is a GET answered with 2xx or 304. */
export function aggregateLog(content: string, format: LogFormat, dayOf: (at: Date) => string): { rows: LogRow[]; totals: LogTotals } {
  let lines = content.split(/\r?\n/).filter((l) => l.trim());
  let columns = CSV_COLUMNS;
  if (format === 'csv' && lines.length && /^"?timestamp"?\s*,/i.test(lines[0])) {
    columns = splitCsv(lines[0]).map((c) => c.toLowerCase());
    lines = lines.slice(1);
  }
  const parse = (line: string): LogEntry | null => {
    if (format === 'combined') return parseCombined(line);
    if (format === 'json') return parseJson(line);
    const cells = splitCsv(line);
    const get = (name: string) => cells[columns.indexOf(name)];
    return entry({ timestamp: get('timestamp') ? new Date(get('timestamp')) : null, ip: get('ip'), method: get('method'), url: get('url'),
      status: get('status') || NaN, referrer: text(get('referrer')), userAgent: text(get('user_agent')) });
  };

  const totals: LogTotals = { total_lines: lines.length, processed_lines: 0, failed_lines: 0, objected_lines: 0, bot_lines: 0, asset_lines: 0 };
  const rows = new Map<string, LogRow>();
  const visitors = new Set<string>();
  const agents = new Map<string, { bot: boolean; device: string; browser: string }>();
  for (const line of lines) {
    const e = parse(line);
    if (!e) { totals.failed_lines++; continue; }
    totals.processed_lines++;
    if (e.gpc) { totals.objected_lines++; continue; }
    const ua = e.userAgent ?? '';
    let agent = agents.get(ua);
    if (!agent) {
      agent = { bot: !!ua && classifyAgent(ua).classId !== 'human_visitor', device: deviceType(e.userAgent), browser: browserAndOs(ua).browser ?? 'unknown' };
      agents.set(ua, agent);
    }
    if (agent.bot) { totals.bot_lines++; continue; }
    const url = logPath(e.url);
    if (ASSET.test(url)) { totals.asset_lines++; continue; }

    const date = dayOf(e.timestamp);
    const referrer = referrerHost(e.referrer);
    const key = JSON.stringify([date, url, agent.device, agent.browser, referrer]);
    let row = rows.get(key);
    if (!row) {
      row = { date, url, device_type: agent.device, browser: agent.browser, referrer_domain: referrer, page_views: 0, unique_visitors: 0,
        load_time_sum: 0, load_time_samples: 0, status_2xx: 0, status_3xx: 0, status_4xx: 0, status_5xx: 0 };
      rows.set(key, row);
    }
    const cls = Math.floor(e.status / 100);
    if (cls === 2) row.status_2xx++; else if (cls === 3) row.status_3xx++; else if (cls === 4) row.status_4xx++; else if (cls === 5) row.status_5xx++;
    if (e.method !== 'GET' || (cls !== 2 && e.status !== 304)) continue;
    row.page_views++;
    if (e.loadTime) { row.load_time_sum += e.loadTime; row.load_time_samples++; }
    // Distinct per page and day; not split by referrer, or one visitor would count once per referrer.
    const visitor = JSON.stringify([date, url, e.ip, ua]);
    if (!visitors.has(visitor)) { visitors.add(visitor); row.unique_visitors++; }
  }
  return { rows: [...rows.values()], totals };
}
