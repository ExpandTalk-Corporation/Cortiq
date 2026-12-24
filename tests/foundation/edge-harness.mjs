import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

// Every loaded file is compiled with vm.compileFunction and run WITHOUT a separate vm
// context, so it shares this module's own realm (Array, Object, Error, ...). A per-file
// vm.runInNewContext would isolate each file into its own realm: `instanceof Error` would
// then fail across module boundaries, and values built by handler code (arrays, plain
// objects) would fail strict deep-equal against literals in the test file even when they
// are structurally identical (Node's documented "same structure but not reference-equal").
//
// Sharing the real realm also means the real `globalThis` is reachable. `globalThis` and
// `self` are therefore bound to a shadow object (prototype-chained to the real globalThis,
// so everything else — JSON, console, ... — still works) so that `globalThis.fetch` /
// `.Deno` agree with the bare `fetch` / `Deno` stubs below, and `globalThis.WebSocket` /
// `.process` are hidden instead of reaching real Node globals — otherwise a missing stub would
// make a real network call instead of failing the test. `.EdgeRuntime` is hidden unless the
// caller passes a stub (loadEdge does, to collect work handed to EdgeRuntime.waitUntil).
const PARAMS = ['exports', 'require', 'Deno', 'Request', 'Response', 'URL', 'fetch', 'crypto', 'TextEncoder', 'TextDecoder', 'AbortSignal', 'Headers', 'btoa', 'atob', 'setTimeout', 'console', 'globalThis', 'self'];
const noopConsole = { log() {}, warn() {}, error() {} };

function runModule(code, filename, { exports, require, Deno, fetch, EdgeRuntime }) {
  const shadow = Object.create(globalThis, {
    fetch: { value: fetch },
    Deno: { value: Deno },
    WebSocket: { value: undefined },
    process: { value: undefined },
    EdgeRuntime: { value: EdgeRuntime },
  });
  const fn = compileFunction(code, PARAMS, { filename });
  return fn(exports, require, Deno, Request, Response, URL, fetch, globalThis.crypto, TextEncoder, TextDecoder, AbortSignal, Headers, btoa, atob, setTimeout, noopConsole, shadow, shadow);
}

// Work handed to EdgeRuntime.waitUntil runs after the response in production. By default the
// returned handler waits for it before resolving, so tests can assert what it wrote; pass
// { flushWaitUntil: false } to get the raw handler, with the pending work on handler.waitUntilWork.
// { edgeRuntime: false } hides EdgeRuntime entirely (code then takes its no-runtime path).
export function loadEdge(name, client, { env = {}, fetch = async () => { throw new Error('Unexpected outbound request'); }, flushWaitUntil = true, edgeRuntime = true } = {}) {
  let handler;
  const cache = new Map();
  const waitUntilWork = [];
  const EdgeRuntime = edgeRuntime ? { waitUntil: (p) => { waitUntilWork.push(p); } } : undefined;
  const Deno = { serve: fn => { handler = fn; }, env: { get: key => env[key] ?? 'test-value' } };
  function load(url) {
    if (cache.has(url.href)) return cache.get(url.href);
    const exports = {};
    cache.set(url.href, exports);
    const code = ts.transpileModule(readFileSync(url, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const require = (specifier) => {
      if (specifier.startsWith('.')) return load(new URL(specifier, url));
      if (specifier.includes('supabase-js')) return { createClient: () => client };
      if (specifier.includes('http/server')) return { serve: fn => { handler = fn; } };
      if (specifier.includes('/xhr@')) return {};
      throw new Error(`Unhandled dependency: ${specifier}`);
    };
    runModule(code, url.href, { exports, require, Deno, fetch, EdgeRuntime });
    return exports;
  }
  load(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url));
  const raw = handler;
  if (!flushWaitUntil) return Object.assign((req) => raw(req), { waitUntilWork });
  return async (req) => {
    const res = await raw(req);
    while (waitUntilWork.length) await Promise.allSettled(waitUntilWork.splice(0));
    return res;
  };
}

// Exposed only for a harness self-test: compiles and runs a source string the same way
// loadEdge compiles a file, without needing a real file on disk.
export function compileEdgeSource(code, { fetch = async () => { throw new Error('Unexpected outbound request'); } } = {}) {
  const exports = {};
  const Deno = { serve() {}, env: { get: () => 'test-value' } };
  const require = (specifier) => { throw new Error(`Unhandled dependency: ${specifier}`); };
  runModule(code, 'inline-test.ts', { exports, require, Deno, fetch });
  return exports;
}

// Answers the two reads mintClient (_shared/mcp/mint.ts) makes before any other read, so a test of mcp-server or
// public-api sees only the calls it is about. The mint itself is tested in mcp-mint.test.mjs.
export const withMint = (resolve, siteId = 's1') => (op) => {
  if (op.rpc === 'mcp_mint_subject') return { data: 'owner-1', error: null };
  if (op.table === 'sites' && op.columns === 'id') return { data: [{ id: siteId }], error: null };
  return resolve(op);
};

export function mockDatabase(resolve, rpc) {
  const calls = [];
  // No explicit `rpc` argument: route rpc() calls through `resolve`, the same way table
  // operations do via `then()`, and record them in `calls`. An explicit `rpc` argument
  // answers directly and is never recorded (today's behaviour, kept unchanged).
  const defaultRpc = async (name, args) => {
    const op = { rpc: name, args, type: 'rpc' };
    calls.push(op);
    return resolve(op);
  };
  const client = {
    rpc: rpc || defaultRpc,
    from(table) {
      const operation = { table, type: 'select', filters: [], conditions: [], payload: null };
      const query = {
        select(columns) { operation.columns = columns; return query; },
        insert(payload) { operation.type = 'insert'; operation.payload = payload; return query; },
        update(payload) { operation.type = 'update'; operation.payload = payload; return query; },
        upsert(payload) { operation.type = 'upsert'; operation.payload = payload; return query; },
        _cond(op, column, value) { operation.conditions.push({ op, column, value }); return query; },
        eq(column, value) { operation.filters.push([column, value]); return query._cond('eq', column, value); },
        neq(column, value) { return query._cond('neq', column, value); },
        lt(column, value) { return query._cond('lt', column, value); },
        lte(column, value) { return query._cond('lte', column, value); },
        gte(column, value) { return query._cond('gte', column, value); },
        like(column, value) { return query._cond('like', column, value); },
        ilike(column, value) { return query._cond('ilike', column, value); },
        is(column, value) { return query._cond('is', column, value); },
        in(column, values) { return query._cond('in', column, values); },
        contains(column, value) { return query._cond('contains', column, value); },
        range(from, to) { operation.range = [from, to]; return query; },
        order() { return query; }, limit() { return query; }, not() { return query; },
        or() { return query; },
        then(yes, no) { calls.push(operation); return Promise.resolve(resolve(operation)).then(yes, no); },
        maybeSingle() { return query; }, single() { return query; },
      };
      return query;
    },
  };
  return { client, calls };
}
