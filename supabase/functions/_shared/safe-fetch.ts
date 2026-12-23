// Server-side GET with SSRF checks on every hop, a streaming size cap, a timeout and a post-response DNS re-check.
// Spec 2026-12-02 §11.9. Strict DNS pinning is not available in Supabase Edge fetch; see the spec's known limitation.
import { assertSafeUrl, resolvePublic, type Resolver } from './safe-url.ts';

export interface SafeFetchOptions {
  fetchImpl?: typeof fetch;
  resolve?: Resolver | null;
  maxHops?: number;
  maxBytes?: number;
  timeoutMs?: number;
  headers?: (hopUrl: URL) => Record<string, string>;
  /** Also record each hop's response header names (lowercase) and its `server` value. */
  hopHeaders?: boolean;
}

export interface SafeFetchHop {
  url: string;
  status: number;
  headerNames?: string[];
  server?: string;
}

export async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0, truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= maxBytes) { truncated = size > maxBytes; await reader.cancel(); break; }
  }
  const bytes = new Uint8Array(Math.min(size, maxBytes));
  let off = 0;
  for (const c of chunks) { const part = c.subarray(0, bytes.length - off); bytes.set(part, off); off += part.length; if (off >= bytes.length) break; }
  return { text: new TextDecoder().decode(bytes), truncated };
}

export async function safeFetch(url: string, opts: SafeFetchOptions = {}) {
  const doFetch = opts.fetchImpl ?? fetch;
  const maxHops = opts.maxHops ?? 10, maxBytes = opts.maxBytes ?? 2_000_000, timeoutMs = opts.timeoutMs ?? 8000;
  const hops: SafeFetchHop[] = [];
  let current = url;
  for (let i = 0; i <= maxHops; i++) {
    const safe = opts.resolve === undefined ? await assertSafeUrl(current) : await assertSafeUrl(current, opts.resolve);
    const res = await doFetch(safe.toString(), { redirect: 'manual', headers: opts.headers?.(safe) ?? {}, signal: AbortSignal.timeout(timeoutMs) });
    try {
      await (opts.resolve === undefined ? resolvePublic(safe.hostname) : resolvePublic(safe.hostname, opts.resolve));
    } catch {
      await res.body?.cancel();
      throw new Error('Blocked host (re-resolved to private IP)');
    }
    hops.push(opts.hopHeaders
      ? { url: safe.toString(), status: res.status, headerNames: [...res.headers.keys()].map((k) => k.toLowerCase()).sort(), server: (res.headers.get('server') ?? '').slice(0, 80) }
      : { url: safe.toString(), status: res.status });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      current = new URL(location, safe).toString();
      continue;
    }
    const { text, truncated } = await readCapped(res, maxBytes);
    return { hops, finalUrl: safe.toString(), status: res.status, headers: res.headers, body: text, truncated };
  }
  throw new Error('Too many redirects');
}
