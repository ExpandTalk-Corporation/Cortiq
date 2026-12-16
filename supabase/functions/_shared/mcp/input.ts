// Strict JSON-schema subset for tool arguments. Messages name the field, never echo the value.
import type { ObjectSchema, PropSchema } from './types.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validDate(s: string): boolean {
  if (!DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function checkProp(name: string, p: PropSchema, v: unknown): string | null {
  switch (p.type) {
    case 'string':
      if (typeof v !== 'string') return `${name} must be a string`;
      if (p.maxLength !== undefined && v.length > p.maxLength) return `${name} is too long`;
      if (p.enum && !p.enum.includes(v)) return `${name} has an unsupported value`;
      if (p.format === 'date' && !validDate(v)) return `${name} must be YYYY-MM-DD`;
      if (p.format === 'uuid' && !UUID.test(v)) return `${name} must be a uuid`;
      return null;
    case 'integer':
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `${name} must be a number`;
      if (p.type === 'integer' && !Number.isInteger(v)) return `${name} must be an integer`;
      if (p.minimum !== undefined && v < p.minimum) return `${name} is too small`;
      if (p.maximum !== undefined && v > p.maximum) return `${name} is too large`;
      return null;
    case 'boolean':
      return typeof v === 'boolean' ? null : `${name} must be a boolean`;
    default:
      return `${name} has an unsupported type`;              // fail closed: a schema type nobody checks is refused
  }
}

export function validateInput(schema: ObjectSchema, input: unknown):
  { ok: true; value: Record<string, unknown> } | { ok: false; message: string } {
  if (input === undefined) input = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'arguments must be an object' };
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(schema.properties, key)) return { ok: false, message: 'unknown argument' };
  }
  for (const req of schema.required ?? []) {
    if (value[req] === undefined) return { ok: false, message: `${req} is required` };
  }
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (value[key] === undefined) continue;
    const err = checkProp(key, prop, value[key]);
    if (err) return { ok: false, message: err };
  }
  return { ok: true, value: { ...value } };
}
