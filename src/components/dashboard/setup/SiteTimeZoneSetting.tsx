// Report time zone for a site (sites.timezone). Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md.
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { browserTimeZone, normalizeTimeZone, timeZoneOptions } from '@/lib/siteTime';
import type { SitePatch } from '@/hooks/useSites';
import type { Site } from '@/types/dashboard';

interface Props {
  site: Site;
  onSiteUpdated?: (patch: SitePatch) => void;
}

export function SiteTimeZoneSetting({ site, onSiteUpdated }: Props) {
  const { toast } = useToast();
  const saved = normalizeTimeZone(site.timezone);
  const [value, setValue] = useState(saved);
  const [saving, setSaving] = useState(false);
  const browser = browserTimeZone();
  const options = useMemo(() => timeZoneOptions(saved), [saved]);

  const save = async () => {
    setSaving(true);
    const { error } = await supabase.from('sites').update({ timezone: value }).eq('id', site.id);
    setSaving(false);
    if (error) {
      toast({ title: 'Time zone not saved', description: error.message, variant: 'destructive' });
      return;
    }
    onSiteUpdated?.({ timezone: value });
    toast({ title: 'Time zone saved', description: `Report days now start at midnight in ${value}.` });
  };

  return (
    <div className="space-y-2">
      <label htmlFor={`tz-${site.id}`} className="font-medium">Report time zone</label>
      <p className="text-xs text-muted-foreground">
        Days in reports start and end at midnight in this time zone, like a GA4 property time zone.
        Reports built from individual events follow a change for past days too. Daily counters
        (heatmap grid, navigation clicks, imported server logs) keep the day they were counted
        under. Consent-free aggregate counts and link click counts use this zone from the moment it is
        saved; changing it starts today's aggregate visitor count afresh.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <select
          id={`tz-${site.id}`}
          className="h-9 max-w-full rounded-md border border-input bg-background px-2 text-sm"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        >
          {options.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
        </select>
        <Button size="sm" onClick={save} disabled={saving || value === saved}>{saving ? 'Saving…' : 'Save'}</Button>
        {browser !== value && (
          <Button size="sm" variant="ghost" onClick={() => setValue(browser)}>Use my time zone ({browser})</Button>
        )}
      </div>
    </div>
  );
}
