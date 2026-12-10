// Loads an Edge Function handler for foundation tests. The handler and its relative `_shared/*.ts`
// imports are transpiled and run in a sandbox; `mocks` maps an import suffix (e.g. '_shared/supabase.ts')
// to a module object and wins over the real file. Any other non-relative import throws, so a test
// notices when a handler gains a dependency it does not mock.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const compile = (url) => ts.transpileModule(readFileSync(url, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

export function loadHandler(fileUrl, { env = {}, fetch, mocks = {}, globals = {} } = {}) {
  let handler;
  const cache = new Map();
  const base = {
    Request, Response, URL, URLSearchParams, Headers, TextEncoder, TextDecoder, AbortController, AbortSignal,
    setTimeout, clearTimeout, Date, JSON, Math, Number, String, Array, Object, Set, Map, Promise, Error, RegExp,
    crypto: globalThis.crypto, atob, btoa,
    console: { log() {}, warn() {}, error() {}, info() {} },
    Deno: { env: { get: (k) => env[k] }, serve: (fn) => { handler = fn; } },
    fetch,
    ...globals,
  };
  const load = (url) => {
    const key = url.href;
    if (cache.has(key)) return cache.get(key);
    const module = { exports: {} };
    cache.set(key, module.exports);
    runInNewContext(compile(url), { ...base, exports: module.exports, module, require: (spec) => resolve(spec, url) });
    cache.set(key, module.exports);
    return module.exports;
  };
  const resolve = (spec, from) => {
    for (const [suffix, mod] of Object.entries(mocks)) if (spec.endsWith(suffix)) return mod;
    if (spec.startsWith('.')) return load(new URL(spec, from));
    throw new Error(`Unhandled dependency: ${spec}`);
  };
  load(fileUrl);
  return handler;
}
