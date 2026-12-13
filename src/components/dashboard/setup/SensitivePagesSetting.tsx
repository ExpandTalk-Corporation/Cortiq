// Sensitive pages (spec 2026-12-12 §3.2, §3.3, §5): industry preset, CortIQ's suggestions with the matched term, and
// the customer's own path decisions. Shown only for sites in CortIQ's test programme.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { usePrivacyRiskEnabled, useSensitivePathMutations, useSensitivePaths } from '@/hooks/usePrivacyRisk';
import type { SitePatch } from '@/hooks/useSites';
import type { Site } from '@/types/dashboard';
import { ART9_CATEGORIES } from '../../../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import type { Art9Category } from '../../../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import { normalisePathPattern } from '../../../../supabase/functions/_shared/privacy-intel/sensitive-paths.ts';
import { ART9_LABEL, PRESET_NOTE, PREVIEW_NOTE } from '../../../../supabase/functions/_shared/privacy-intel/owner-copy.ts';

interface Props { site: Site; onSiteUpdated?: (patch: SitePatch) => void }

const select = 'h-9 max-w-full rounded-md border border-input bg-background px-2 text-sm';

export function SensitivePagesSetting({ site, onSiteUpdated }: Props) {
  const enabled = usePrivacyRiskEnabled(site.id);
  const paths = useSensitivePaths(site.id, !!enabled.data);
  const { decide, add, remove } = useSensitivePathMutations(site.id);
  const { toast } = useToast();
  const [preset, setPreset] = useState<string>(site.sensitive_industry ?? '');
  const [path, setPath] = useState('');
  const [category, setCategory] = useState<Art9Category>('health');

  if (!enabled.data) return null;

  const savePreset = async () => {
    const value = preset || null;
    const { error } = await supabase.from('sites').update({ sensitive_industry: value } as never).eq('id', site.id);
    if (error) { toast({ title: 'Industry not saved', description: error.message, variant: 'destructive' }); return; }
    onSiteUpdated?.({ sensitive_industry: value });
    toast({ title: 'Industry saved', description: 'Applies from the next Tracking Check run.' });
  };
  const addPath = (status: 'confirmed' | 'rejected') => {
    const p = normalisePathPattern(path);
    if (!p) { toast({ title: 'Invalid path', description: 'Start with "/", no spaces, at most 200 characters and three "*".', variant: 'destructive' }); return; }
    add.mutate({ path_pattern: p, category, status }, {
      onSuccess: () => setPath(''),
      onError: (e) => toast({ title: 'Path not saved', description: (e as Error).message, variant: 'destructive' }),
    });
  };
  const suggested = (paths.data ?? []).filter((r) => r.status === 'suggested');
  const decided = (paths.data ?? []).filter((r) => r.status !== 'suggested');

  return (
    <div className="space-y-3">
      <p className="font-medium">Sensitive pages</p>
      <p className="text-xs text-muted-foreground">{PREVIEW_NOTE}</p>

      <div className="space-y-1">
        <label htmlFor={`industry-${site.id}`} className="text-sm">Industry preset</label>
        <p className="text-xs text-muted-foreground">{PRESET_NOTE}</p>
        <div className="flex flex-wrap items-center gap-2">
          <select id={`industry-${site.id}`} className={select} value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="">None</option>
            {ART9_CATEGORIES.map((c) => <option key={c} value={c}>{ART9_LABEL[c]}</option>)}
          </select>
          <Button size="sm" onClick={savePreset} disabled={preset === (site.sensitive_industry ?? '')}>Save</Button>
        </div>
      </div>

      <div className="space-y-1">
        <p className="text-sm">Suggested by CortIQ</p>
        {suggested.length === 0 && <p className="text-xs text-muted-foreground">No open suggestions.</p>}
        <ul className="space-y-1">
          {suggested.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <code className="break-all">{r.path_pattern}</code>
              <span>{ART9_LABEL[r.category]}</span>
              {r.matched_term && <span className="text-xs text-muted-foreground">matched term "{r.matched_term}"</span>}
              <Button size="sm" variant="outline" onClick={() => decide.mutate({ id: r.id, status: 'confirmed' })}>Confirm</Button>
              <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: r.id, status: 'rejected' })}>Reject</Button>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-1">
        <p className="text-sm">Your decisions</p>
        <ul className="space-y-1">
          {decided.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <code className="break-all">{r.path_pattern}</code>
              <span>{ART9_LABEL[r.category]}</span>
              <span className="text-xs">{r.status === 'confirmed' ? 'Confirmed' : 'Rejected'}</span>
              {r.source === 'term'
                ? <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: r.id, status: r.status === 'confirmed' ? 'rejected' : 'confirmed' })}>
                    {r.status === 'confirmed' ? 'Reject instead' : 'Confirm instead'}
                  </Button>
                : <Button size="sm" variant="ghost" onClick={() => remove.mutate(r.id)}>Remove</Button>}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="h-9 w-56" placeholder="/treatments/ or /clinic/*/booking" value={path} onChange={(e) => setPath(e.target.value)} aria-label="Path" />
          <select className={select} value={category} onChange={(e) => setCategory(e.target.value as Art9Category)} aria-label="Category">
            {ART9_CATEGORIES.map((c) => <option key={c} value={c}>{ART9_LABEL[c]}</option>)}
          </select>
          <Button size="sm" onClick={() => addPath('confirmed')} disabled={!path || add.isPending}>Mark sensitive</Button>
          <Button size="sm" variant="ghost" onClick={() => addPath('rejected')} disabled={!path || add.isPending}>Mark not sensitive</Button>
        </div>
        <p className="text-xs text-muted-foreground">A path ending in "/" covers everything under it ("/" alone is the home page only); "*" stands for one path segment.</p>
      </div>
    </div>
  );
}
