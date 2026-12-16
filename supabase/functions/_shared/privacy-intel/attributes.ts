// supabase/functions/_shared/privacy-intel/attributes.ts
// Spec 2026-12-02 §4.1–§4.2, §4.6: what a fact can say. A fact = subject + attribute + source + context; this catalogue
// defines each attribute's value type, unit, allowed subjects and source kinds, and whether it may appear in a share
// link. The privacy_facts SQL CHECKs are generated from it in PR 3 (ontology-generator approach). Erasable TS only.
import { PURPOSES } from '../jurisdiction/types.ts';
import type { Market } from '../jurisdiction/types.ts';

export const ATTRIBUTES_VERSION = '2026.12.03-1';
export const SOURCE_KINDS = ['observed_test', 'observed_traffic', 'configured', 'customer_declared', 'legal_assessment'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export const SUBJECT_KINDS = ['cookie', 'storage_key', 'vendor', 'tag', 'request', 'consent_signal', 'setting', 'transfer', 'contract', 'market_traffic'] as const;
export type SubjectKind = typeof SUBJECT_KINDS[number];
// duration: whole seconds ≥ 0 or 'session'. ratio: 0–1. country_list: ISO 3166-1 alpha-2, upper case.
export type ValueType = 'duration' | 'enum' | 'enum_list' | 'string' | 'boolean' | 'ratio' | 'count' | 'country_list' | 'hash';

export interface AttributeDef {
  id: string; subjects: readonly SubjectKind[]; valueType: ValueType; unit: 'seconds' | 'ratio' | null;
  values?: readonly string[]; sourceKinds: readonly SourceKind[]; shareable: boolean; description: string;
}

const CATEGORIES = ['necessary', 'analytics', 'marketing', 'preferences'];
const TEST = ['observed_test'] as const;
const CONFIG_DECLARED = ['configured', 'customer_declared'] as const;

export const ATTRIBUTES: readonly AttributeDef[] = [
  { id: 'lifetime', subjects: ['cookie'], valueType: 'duration', unit: 'seconds', sourceKinds: ['observed_test', 'configured', 'customer_declared'], shareable: true,
    description: 'Cookie lifetime: expiry minus the time it was set, or session.' },
  { id: 'presence', subjects: ['cookie', 'storage_key', 'tag', 'request'], valueType: 'enum', unit: null, values: ['present', 'absent'], sourceKinds: TEST, shareable: true,
    description: 'Seen or not seen in a comparable run (§4.5); never "removed".' },
  { id: 'category', subjects: ['cookie', 'storage_key', 'tag', 'vendor'], valueType: 'enum', unit: null, values: CATEGORIES, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Consent category a CMP or the customer assigns.' },
  { id: 'purposes', subjects: ['cookie', 'storage_key', 'tag', 'vendor', 'request'], valueType: 'enum_list', unit: null, values: PURPOSES, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Purposes (jurisdiction engine PURPOSES) a configuration or the customer states.' },
  { id: 'vendor', subjects: ['cookie', 'storage_key', 'tag', 'request'], valueType: 'string', unit: null, sourceKinds: ['observed_test', 'configured', 'customer_declared'], shareable: true,
    description: 'Vendor id from tracking-vendors.ts.' },
  { id: 'partitioned', subjects: ['cookie'], valueType: 'boolean', unit: null, sourceKinds: TEST, shareable: true,
    description: 'Cookie set with the Partitioned attribute (CHIPS).' },
  { id: 'third_party', subjects: ['cookie', 'request'], valueType: 'boolean', unit: null, sourceKinds: TEST, shareable: true,
    description: 'Set by or sent to a host outside the site\'s registrable domain.' },
  { id: 'set_by', subjects: ['cookie'], valueType: 'enum', unit: null, values: ['http', 'js'], sourceKinds: TEST, shareable: true,
    description: 'Set by a Set-Cookie header or by document.cookie (browser caps differ).' },
  { id: 'renewed_on_activity', subjects: ['cookie'], valueType: 'boolean', unit: null, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Expiry is reset on each visit.' },
  { id: 'retention', subjects: ['setting'], valueType: 'duration', unit: 'seconds', sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Data retention period of a configured tool (e.g. GA4 event data).' },
  { id: 'consent_signal', subjects: ['consent_signal'], valueType: 'enum', unit: null, values: ['granted', 'denied', 'not_set'], sourceKinds: TEST, shareable: true,
    description: 'State of a vendor consent signal (e.g. Consent Mode ad_user_data) in a request.' },
  { id: 'enhanced_conversions', subjects: ['setting'], valueType: 'boolean', unit: null, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Enhanced Conversions switched on (method hashed_contact).' },
  { id: 'traffic_share', subjects: ['market_traffic'], valueType: 'ratio', unit: 'ratio', sourceKinds: ['observed_traffic'], shareable: true,
    description: 'Share of consent answers from a market in the period.' },
  { id: 'consent_answers', subjects: ['market_traffic'], valueType: 'count', unit: null, sourceKinds: ['observed_traffic'], shareable: true,
    description: 'Number of consent answers from a market in the period.' },
  { id: 'policy_hash', subjects: ['setting'], valueType: 'hash', unit: null, sourceKinds: ['configured'], shareable: false,
    description: 'SHA-256 of a fetched policy document.' },
  { id: 'transfer_countries', subjects: ['transfer', 'vendor'], valueType: 'country_list', unit: null, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Countries personal data is transferred to or accessed from.' },
  { id: 'contract_terms_accepted', subjects: ['contract'], valueType: 'boolean', unit: null, sourceKinds: CONFIG_DECLARED, shareable: false,
    description: 'Vendor terms (e.g. Google customer data terms) accepted.' },
];

const byId = new Map(ATTRIBUTES.map((a) => [a.id, a]));
export const attribute = (id: string): AttributeDef | null => byId.get(id) ?? null;
export const isAttribute = (id: string): boolean => byId.has(id);
export const allowsSource = (id: string, kind: SourceKind): boolean => !!byId.get(id)?.sourceKinds.includes(kind);
export const allowsSubject = (id: string, kind: SubjectKind): boolean => !!byId.get(id)?.subjects.includes(kind);

const COUNTRY = /^[A-Z]{2}$/;
const HASH = /^[a-f0-9]{64}$/;

/** Errors for a value of this attribute; [] = valid. */
export function validateFactValue(id: string, value: unknown): string[] {
  const a = byId.get(id);
  if (!a) return [`unknown attribute ${id}`];
  const isList = (check: (v: unknown) => boolean) => Array.isArray(value) && value.every(check) && new Set(value).size === value.length;
  let ok: boolean;
  switch (a.valueType) {
    case 'duration': ok = value === 'session' || (Number.isInteger(value) && (value as number) >= 0); break;
    case 'enum': ok = typeof value === 'string' && a.values!.includes(value); break;
    case 'enum_list': ok = isList((v) => typeof v === 'string' && a.values!.includes(v)); break;
    case 'string': ok = typeof value === 'string' && value.length > 0 && value.length <= 500; break;
    case 'boolean': ok = typeof value === 'boolean'; break;
    case 'ratio': ok = typeof value === 'number' && value >= 0 && value <= 1; break;
    case 'count': ok = Number.isInteger(value) && (value as number) >= 0; break;
    case 'country_list': ok = isList((v) => typeof v === 'string' && COUNTRY.test(v)); break;
    case 'hash': ok = typeof value === 'string' && HASH.test(value); break;
  }
  return ok ? [] : [`${id}: invalid ${a.valueType} value`];
}

export interface FactContext {
  market?: Market; consent_state?: string;
  environment?: { test_location?: string; browser?: string; engine_version?: string };
  period?: { from: string; to: string };
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const c = (v as Record<string, unknown>)[k];
      if (c !== undefined) out[k] = canonical(c);
    }
    return out;
  }
  return v;
}
/** Canonical string of a context (§4.2): part of a fact's identity. */
export const contextKey = (ctx: FactContext): string => JSON.stringify(canonical(ctx));
