// supabase/functions/_shared/ip.ts
// The single IP truncation used by every Edge Function before an IP is stored. The database trigger
// public.auto_anonymize_ip() applies the same rule again (migration 20261129000001), so a writer that
// skips this helper still cannot store a full address.

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIPv4(s: string): number[] | null {
  const m = IPV4.exec(s);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/** Eight 16-bit groups, or null when the text is not an IPv6 address. Accepts an embedded IPv4 tail. */
function parseIPv6(s: string): number[] | null {
  let text = s.toLowerCase();
  const lastColon = text.lastIndexOf(':');
  if (text.slice(lastColon + 1).includes('.')) {
    const v4 = parseIPv4(text.slice(lastColon + 1));
    if (!v4) return null;
    const hex = (hi: number, lo: number) => ((hi << 8) | lo).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hex(v4[0], v4[1])}:${hex(v4[2], v4[3])}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const toGroups = (h: string) => (h === '' ? [] : h.split(':'));
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/** Strips a list, brackets, a port and a CIDR suffix: "[2001:db8::1]:443", "1.2.3.4:80", "1.2.3.0/24". */
function clean(raw: string): string {
  let s = raw.split(',')[0].trim();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracket) s = bracket[1];
  s = s.replace(/\/\d{1,3}$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  return s;
}

/**
 * Truncates an IP to its network: IPv4 /24 ("203.0.113.0"), IPv6 /48 ("2001:db8:1::").
 * An IPv4-mapped IPv6 address is treated as IPv4. Anything that does not parse returns null, never the input.
 */
export function anonymizeIP(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const s = clean(ip);
  const v4 = parseIPv4(s);
  if (v4) return `${v4[0]}.${v4[1]}.${v4[2]}.0`;
  if (!s.includes(':')) return null;
  const g = parseIPv6(s);
  if (!g) return null;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.0`;
  }
  const kept = g.slice(0, 3);
  while (kept.length && kept[kept.length - 1] === 0) kept.pop();
  return kept.length ? `${kept.map((x) => x.toString(16)).join(':')}::` : '::';
}
