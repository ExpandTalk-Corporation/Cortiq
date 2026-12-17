// ecommerce-tracking → session_events: one event per item, ecommerce allowlist only (funnel engine spec §4).
// Order/transaction IDs, user IDs and click IDs are never read here.
import { cleanProps, ECOMMERCE_KEYS } from './session-event-props.js';
import type { SessionEvent } from './session-events.ts';

const MAX_ITEMS = 20;

// deno-lint-ignore no-explicit-any
export function ecommerceSessionEvents(req: { eventType: string; items?: unknown; productData?: any; currency?: unknown; total?: unknown }, now = Date.now()): SessionEvent[] {
  // deno-lint-ignore no-explicit-any
  const raw: any[] = Array.isArray(req.items) ? req.items.slice(0, MAX_ITEMS)
    : req.productData && typeof req.productData === 'object' ? [req.productData] : [{}];
  // The ecommerce-tracking payload carries no client timestamp, so `at` is always the server's receive time.
  const at = new Date(now).toISOString();
  return raw.filter((it) => it && typeof it === 'object').map((it) => ({
    name: req.eventType,
    pagePath: null,
    scope: null,
    at,
    props: cleanProps({
      ...(it.id !== undefined && { item_id: String(it.id) }),
      ...(it.name !== undefined && { item_name: String(it.name) }),
      ...(it.category !== undefined && { item_category: String(it.category) }),
      ...(Number.isFinite(Number(it.price)) && it.price !== undefined && { price: Number(it.price) }),
      ...(Number.isFinite(Number(it.quantity)) && it.quantity !== undefined && { quantity: Number(it.quantity) }),
      ...(typeof (it.currency ?? req.currency) === 'string' && { currency: it.currency ?? req.currency }),
      ...(typeof req.total === 'number' && Number.isFinite(req.total) && { value: req.total }),
    }, ECOMMERCE_KEYS) ?? {},
  }));
}
