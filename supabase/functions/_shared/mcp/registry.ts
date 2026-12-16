import { CATALOG } from './catalog.ts';
import type { Principal, ToolHandler, ToolMeta } from './types.ts';
import * as meta from './tools/meta.ts';
import * as traffic from './tools/traffic.ts';
import * as engagement from './tools/engagement.ts';
import * as forms from './tools/forms.ts';
import * as ai from './tools/ai.ts';

export const HANDLERS: Readonly<Record<string, ToolHandler>> = Object.freeze({ ...meta, ...traffic, ...engagement, ...forms, ...ai });

const BY_NAME = new Map(CATALOG.map((m) => [m.name, m]));

export function getTool(name: unknown): { meta: ToolMeta; handler: ToolHandler } | null {
  if (typeof name !== 'string' || !BY_NAME.has(name) || !Object.hasOwn(HANDLERS, name)) return null;
  return { meta: BY_NAME.get(name)!, handler: HANDLERS[name] };
}

export function listTools(principal: Principal): ToolMeta[] {
  // 'beta' tools are listed too (their description says beta); a permission is what hides a tool.
  return CATALOG.filter((m) => principal.permissions.has(m.permission));
}
