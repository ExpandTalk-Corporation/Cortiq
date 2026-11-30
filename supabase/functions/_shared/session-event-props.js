// props, event names and paths written to session_events (funnel engine). Plain JS so Deno and the
// Node foundation tests share one implementation. Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4.
import { looksIdentifying, cleanPath } from './aggregate.js';

/** Never stored, whatever the caller allows: click IDs, contact details, transaction and person IDs. */
export const BLOCKED_KEYS = Object.freeze([
  'gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id', 'wbraid', 'gbraid',
  'email', 'phone', 'transaction_id', 'order_id', 'user_id', 'visitor_id', 'ip',
]);

/** The only keys ecommerce-tracking may write. */
export const ECOMMERCE_KEYS = Object.freeze(['item_id', 'item_name', 'item_category', 'price', 'quantity', 'currency', 'value']);

const KEY = /^[a-z0-9_]{1,40}$/;
// Product and form identifiers are not about a person; only an email in them is masked.
const ID_KEYS = ['item_id', 'form_id'];
// Numeric amounts: price, quantity and value are never about a person; kept as numbers.
const AMOUNT_KEYS = ['price', 'quantity', 'value'];
const EMAIL = /[^\s/@]+@[^\s/@]+\.[a-z]{2,}/i;
const MAX_BYTES = 1024;
const MAX_VALUE = 100;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Flat props → safe props, or null when the whole value must be rejected (not an object, nested
 * values, or over 1 kB after cleaning). Undefined/null → {}.
 */
export function cleanProps(raw, allow) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== null && typeof value === 'object') return null;
    if (!KEY.test(key) || BLOCKED_KEYS.includes(key)) continue;
    if (allow && !allow.includes(key)) continue;
    if (typeof value === 'string') {
      const v = value.trim().slice(0, MAX_VALUE);
      if (!v) continue;
      const identifying = ID_KEYS.includes(key) ? EMAIL.test(v) : looksIdentifying(v);
      out[key] = identifying ? ':id' : v;
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        // Amount keys (price, quantity, value) are never about a person; kept as numbers.
        // ID_KEYS (item_id, form_id) are product/form numbers, not email addresses; kept as numbers.
        if (AMOUNT_KEYS.includes(key) || ID_KEYS.includes(key)) {
          out[key] = value;
        } else {
          out[key] = looksIdentifying(String(value)) ? ':id' : value;
        }
      }
    } else if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return new TextEncoder().encode(JSON.stringify(out)).length <= MAX_BYTES ? out : null;
}

/** 'Add To Cart' → 'add_to_cart'; null when nothing usable is left. */
export function eventNameFrom(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return v || null;
}

/** URL or path → path without query/fragment, identifying segments as ':id'; null when unusable. */
export function pagePathFrom(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return cleanPath(new URL(raw.trim(), 'https://cortiq.invalid'));
  } catch {
    return null;
  }
}
