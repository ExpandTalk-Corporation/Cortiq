// SSRF guard for server-side fetches: blocks non-http(s) schemes, credentials in URLs, and hosts that are, or
// resolve to, private / loopback / link-local / CGNAT / metadata / multicast / reserved addresses (IPv4 and IPv6,
// including IPv4-mapped, IPv4-compatible, NAT64 and 6to4 forms). Spec 2026-12-02 §11.9.
export type Resolver = (host: string, type: 'A' | 'AAAA') => Promise<string[]>;

const V4_BLOCKED: [number, number][] = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12],
  [0xc0000000, 24], [0xc0000200, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24],
  [0xe0000000, 4], [0xf0000000, 4],
];

function v4ToInt(h: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.some((n) => n > 255) ? null : ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function blockedV4(n: number): boolean {
  return V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
}

/** Expands an IPv6 literal to 8 hextets; null when it is not one. */
function v6Hextets(h: string): number[] | null {
  if (!h.includes(':')) return null;
  let s = h;
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) { const n = v4ToInt(v4[1]); if (n == null) return null; s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`; }
  const [head, tail] = s.split('::');
  if (s.split('::').length > 2) return null;
  const a = head ? head.split(':') : [], b = tail !== undefined && tail ? tail.split(':') : [];
  const fill = tail !== undefined ? 8 - a.length - b.length : 0;
  const all = [...a, ...Array(Math.max(fill, 0)).fill('0'), ...b];
  if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/i.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
}

function blockedV6(x: number[]): boolean {
  const embedded = (hi: number, lo: number) => blockedV4(((hi << 16) >>> 0) + lo);
  if (x.slice(0, 6).every((n) => n === 0)) return true;                                  // ::, ::1, IPv4-compatible
  if (x.slice(0, 5).every((n) => n === 0) && x[5] === 0xffff) return true;               // IPv4-mapped: never fetched
  if (x[0] === 0x64 && x[1] === 0xff9b) return embedded(x[6], x[7]);                     // NAT64
  if (x[0] === 0x2002) return embedded(x[1], x[2]);                                       // 6to4
  if ((x[0] & 0xfe00) === 0xfc00) return true;                                            // unique local
  if ((x[0] & 0xffc0) === 0xfe80 || (x[0] & 0xffc0) === 0xfec0) return true;              // link / site local
  if ((x[0] & 0xff00) === 0xff00) return true;                                            // multicast
  return false;
}

export function isPrivateAddress(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return true;
  const n = v4ToInt(h);
  if (n != null) return blockedV4(n);
  const x = v6Hextets(h);
  return x != null && blockedV6(x);
}

// deno-lint-ignore no-explicit-any
const deno = (globalThis as any).Deno;
const denoResolver: Resolver | null = typeof deno?.resolveDns === 'function'
  ? (host, type) => deno.resolveDns(host, type)
  : null;

/** Resolves A and AAAA once; throws when any answer is private. Returns the addresses for a later re-check. */
export async function resolvePublic(hostname: string, resolve: Resolver | null = denoResolver): Promise<string[]> {
  if (!resolve) return [];
  let ips: string[] = [];
  for (const type of ['A', 'AAAA'] as const) {
    try { ips = ips.concat(await resolve(hostname, type)); } catch { /* no records or resolver unavailable */ }
  }
  if (ips.some(isPrivateAddress)) throw new Error('Blocked host (resolved to private IP)');
  return ips;
}

export async function assertSafeUrl(raw: string, resolve: Resolver | null = denoResolver): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http(s) URLs allowed');
  if (url.username || url.password) throw new Error('Credentials in URL not allowed');
  if (isPrivateAddress(url.hostname)) throw new Error('Blocked host');
  await resolvePublic(url.hostname, resolve);
  return url;
}
