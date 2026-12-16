// A deliberate, caller-facing tool error. `message` is a fixed string written by the handler — never DB or API text.
import type { ToolErrorCode } from './types.ts';

export class ToolError extends Error {
  code: ToolErrorCode;
  constructor(code: ToolErrorCode, message: string) { super(message); this.name = 'ToolError'; this.code = code; }
}
