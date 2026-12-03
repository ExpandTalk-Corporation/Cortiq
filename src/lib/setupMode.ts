// Setup tab: guide for a site that has never sent data, status view once it does (spec 2026-12-04).
// The decision comes from data only; localStorage keeps the guide's platform and step as a convenience.

export type SetupPlatform = 'wordpress' | 'ai' | 'headless' | 'other';
export type SetupStep = 1 | 2 | 3 | 4 | 5;

export const PLATFORMS: { value: SetupPlatform; label: string; description: string }[] = [
  { value: 'wordpress', label: 'WordPress', description: 'Install the CortIQ plugin. No code.' },
  { value: 'ai', label: 'AI-built site', description: 'Built with Claude, Lovable, Bolt, v0 or similar. You get a prompt to give the AI tool.' },
  { value: 'headless', label: 'Headless / JS framework', description: 'Next, Nuxt, Astro, Remix and similar. Snippet in the root layout plus a server adapter.' },
  { value: 'other', label: 'Other site / Tag Manager', description: 'Any HTML site, or Google Tag Manager.' },
];

export interface SetupSignals {
  /** get_measurement_health signals: any count over the last 28 days. */
  signals?: { count_28d: number }[] | null;
  /** site_uptime.snippet_seen_at: the snippet was seen on the home page. */
  snippetSeenAt?: string | null;
  /** A page view or aggregate day ever recorded (older than 28 days included). */
  everHadData?: boolean;
}

/** 'status' as soon as any source has data or the snippet was seen; 'guide' otherwise. */
export function setupMode(s: SetupSignals): 'guide' | 'status' {
  if (s.signals?.some((x) => Number(x.count_28d) > 0)) return 'status';
  if (s.snippetSeenAt) return 'status';
  if (s.everHadData) return 'status';
  return 'guide';
}

export interface StoredSetup { platform?: SetupPlatform; step?: SetupStep }

const key = (siteId: string) => `cortiq.setup.${siteId}`;
const isPlatform = (v: unknown): v is SetupPlatform => PLATFORMS.some((p) => p.value === v);
const isStep = (v: unknown): v is SetupStep => v === 1 || v === 2 || v === 3 || v === 4 || v === 5;

/** Never throws: storage may be blocked, empty or hold junk. */
export function readStoredSetup(siteId: string, storage?: Pick<Storage, 'getItem'>): StoredSetup {
  try {
    const raw = (storage ?? window.localStorage).getItem(key(siteId));
    const v = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object') return {};
    return { ...(isPlatform(v.platform) ? { platform: v.platform } : {}), ...(isStep(v.step) ? { step: v.step } : {}) };
  } catch {
    return {};
  }
}

export function writeStoredSetup(siteId: string, value: StoredSetup, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? window.localStorage).setItem(key(siteId), JSON.stringify(value));
  } catch {
    // Convenience only.
  }
}
