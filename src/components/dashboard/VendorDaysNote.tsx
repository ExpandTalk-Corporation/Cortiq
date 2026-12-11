// Days in this data are not the site's report days (sites.timezone): the vendor sets them.
// Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md, phase 2 (Cloudflare, vendor imports).
import { cn } from '@/lib/utils';

export const VENDOR_DAYS_TEXT = {
  cloudflare: 'Days in UTC (Cloudflare)',
  ga4: "Days in the GA4 property's time zone",
  gsc: "Days in Search Console's time zone (Pacific time)",
  bing: 'Days as reported by Bing Webmaster Tools',
  'google-ads': "Days in the Google Ads account's time zone",
} as const;

export type VendorDaysSource = keyof typeof VENDOR_DAYS_TEXT;

export function VendorDaysNote({ source, className }: { source: VendorDaysSource; className?: string }) {
  return <p className={cn('text-xs text-muted-foreground', className)}>{VENDOR_DAYS_TEXT[source]}</p>;
}
