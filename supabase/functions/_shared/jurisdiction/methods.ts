// supabase/functions/_shared/jurisdiction/methods.ts
// Spec 2026-12-02 §7.1–7.2: how data is processed, kept apart from why (purpose) and from how a vendor carries the
// visitor's choice (vendor-signals.ts). Erasable TS only.
export const METHODS = ['cookie_or_storage', 'ip_address', 'click_id', 'hashed_contact', 'server_upload', 'device_signals'] as const;
export type Method = typeof METHODS[number];
// Detected on customer sites, never used by CortIQ itself.
export const DETECTED_ONLY_METHODS: readonly Method[] = ['device_signals'];
export const isMethod = (v: unknown): v is Method => typeof v === 'string' && (METHODS as readonly string[]).includes(v);
