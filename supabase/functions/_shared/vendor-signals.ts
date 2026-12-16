// supabase/functions/_shared/vendor-signals.ts
// Spec 2026-12-02 §7.3: how an integration carries the visitor's choice. Signals are an implementation check, never a
// purpose. Many-to-many: one (purpose, method) can need several signals, and one signal serves several. Erasable TS only.
import type { Purpose } from './jurisdiction/types.ts';
import type { Method } from './jurisdiction/methods.ts';

export const GOOGLE_SIGNALS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'] as const;
export type GoogleSignal = typeof GOOGLE_SIGNALS[number];

export interface SignalMapping {
  signal: GoogleSignal; purposes: readonly Purpose[] | 'all'; methods: readonly Method[] | 'all'; meaning: string;
}
const AD_PURPOSES: readonly Purpose[] = ['ad_measurement', 'ad_personalization', 'attribution', 'ad_platform_sharing'];

export const GOOGLE_CONSENT_MODE: readonly SignalMapping[] = [
  { signal: 'ad_storage', purposes: AD_PURPOSES, methods: ['cookie_or_storage'],
    meaning: 'Storage of and access to advertising identifiers on the device.' },
  // Broader than Enhanced Conversions: any user data sent to Google for advertising.
  { signal: 'ad_user_data', purposes: AD_PURPOSES, methods: ['hashed_contact', 'server_upload', 'click_id', 'ip_address'],
    meaning: 'Sending user data to Google for advertising purposes.' },
  { signal: 'ad_personalization', purposes: ['ad_personalization'], methods: 'all',
    meaning: 'Personalised advertising, such as remarketing and audiences.' },
  { signal: 'analytics_storage', purposes: ['statistics'], methods: ['cookie_or_storage'],
    meaning: 'Storage of analytics identifiers on the device.' },
];

export function googleSignalsFor(purpose: Purpose, method: Method): GoogleSignal[] {
  return GOOGLE_CONSENT_MODE
    .filter((m) => (m.purposes === 'all' || m.purposes.includes(purpose)) && (m.methods === 'all' || m.methods.includes(method)))
    .map((m) => m.signal);
}

// AC9: Enhanced Conversions is reported only from hashed_contact evidence. A granted ad_user_data signal alone says
// nothing about which data was sent.
export function isEnhancedConversions(observed: { signals?: Partial<Record<GoogleSignal, 'granted' | 'denied'>>; methods: readonly Method[] }): boolean {
  return observed.methods.includes('hashed_contact');
}

// tracking-vendors.ts id → the party whose terms apply (vendor-terms rules carry this as `vendor`).
export const TERMS_OWNERS: Readonly<Record<string, string>> = { 'google-ads': 'google', ga4: 'google' };
export const termsOwnerFor = (vendorId: string): string | null => TERMS_OWNERS[vendorId] ?? null;
