// BLOCKS-LAUNCH test 4 (plan 1b): the service role cannot reach a tool read, and every table or function a tool or
// public-api reads is limited by the cortiq_site claim in the database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { MCP_RPCS } from '../../supabase/functions/_shared/mcp/rpcs.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const MCP = 'supabase/functions/_shared/mcp';
const tools = readdirSync(new URL(`../../${MCP}/tools/`, import.meta.url)).filter((f) => f.endsWith('.ts')).map((f) => `${MCP}/tools/${f}`);
const pipeline = read(`${MCP}/pipeline.ts`);
const publicApi = read('supabase/functions/public-api/index.ts');
const policies = read('supabase/migrations/20261231200049_mcp_claim_policies.sql');
const covered = new Set([...policies.slice(policies.indexOf('ARRAY['), policies.indexOf('] LOOP')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));

test('tools, ScopedDb and the catalog never see a client factory, an environment variable or the service role', () => {
  for (const f of [...tools, `${MCP}/scoped-db.ts`, `${MCP}/catalog.ts`]) {
    assert.doesNotMatch(read(f), /SERVICE_ROLE|service_role|createClient|Deno\.env/, f);
  }
});

test('the pipeline hands only the minted client to a tool', () => {
  assert.match(pipeline, /db: scopedDb\(minted, /);
  assert.match(pipeline, /siteTimeZone\(minted, /);
  assert.match(pipeline, /defaultServices\(minted, id\)/);
  const uses = [...pipeline.matchAll(/(\w+)\(service\b/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(uses)].sort(), ['consumeRateLimit', 'recordToolCall']);
  assert.doesNotMatch(pipeline, /service\.(from|rpc)/);
});

test('public-api reads customer data only through the minted client', () => {
  const main = publicApi.slice(publicApi.indexOf('serve(async'));
  const handlers = [...main.matchAll(/await handleGet\w+\((.*)\);/g)].map((m) => m[1]);
  assert.equal(handlers.length, 7);
  for (const args of handlers) assert.match(args, /, reads$/);
  assert.doesNotMatch(main, /service\s*\.\s*(from|rpc)/);
});

test('every table a tool or public-api reads has the claim policy', () => {
  const read1 = [...read(`${MCP}/catalog.ts`).matchAll(/tables:\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
  const read2 = [...publicApi.matchAll(/\.from\('([a-z_]+)'\)/g)].map((m) => m[1]);
  assert.ok(read1.length > 20 && read2.length >= 6);
  for (const t of new Set([...read1, ...read2])) assert.ok(covered.has(t), `${t} has no mcp_claim_select policy: add it in a new migration`);
});

test('tools call no database function themselves, and those the pipeline offers are listed and tested', () => {
  for (const f of tools) assert.doesNotMatch(read(f), /\.rpc\(/, f);
  assert.deepEqual([...pipeline.matchAll(/\.rpc\('([a-z_]+)'/g)].map((m) => m[1]), [...MCP_RPCS]);
  const listed = read('supabase/tests/database/mcp_claim_isolation.test.sql').match(/proname = ANY \(ARRAY\[([^\]]*)\]/)[1];
  assert.deepEqual([...listed.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]), [...MCP_RPCS]);
});
