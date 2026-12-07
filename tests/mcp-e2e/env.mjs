// E2E runs only when the local stack is up: MCP_E2E_API_URL=http://127.0.0.1:54921 (scripts/mcp-test/start-stack.sh env).
import { execFileSync } from 'node:child_process';
const apiUrl = process.env.MCP_E2E_API_URL;
export const E2E = apiUrl ? { apiUrl, serviceKey: process.env.MCP_E2E_SERVICE_KEY, dbUrl: process.env.MCP_E2E_DB_URL } : null;
// Exported so Task 14's no-todo test can allow exactly this skip reason, instead of a hardcoded string that drifts.
export const SKIP_REASON = 'local stack not running (set MCP_E2E_API_URL)';
export const skip = E2E ? false : SKIP_REASON;

export async function mcpCall(key, body, fn = 'mcp-server') {
  const res = await fetch(`${E2E.apiUrl}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* raw */ }
  return { status: res.status, text, json };
}
export const call = (key, name, args = {}, id = 1) =>
  mcpCall(key, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

export function sql(query) {
  return execFileSync('psql', [E2E.dbUrl, '-tAc', query], { encoding: 'utf8' }).trim();
}
