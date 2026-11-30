import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { useFunnels, type SavedFunnel } from '@/hooks/useFunnels';
import { useFunnelReport } from '@/hooks/useFunnelReport';
import { useFunnelExplore } from '@/hooks/useFunnelExplore';
import { FunnelChart } from '../funnels/FunnelChart';
import { FunnelStepEditor } from '../funnels/FunnelStepEditor';
import {
  FUNNEL_COPY, cleanSteps, coverageText, newStep, pageScopeText, validateSteps, type FunnelReport, type FunnelStep,
} from '@/lib/funnelSteps';

type Draft = { id?: string; funnel_name: string; steps: FunnelStep[] };

function ReportView({ report, clipped }: { report: FunnelReport; clipped?: boolean }) {
  const pageScope = pageScopeText(report.page_scope_visits);
  const coverage = coverageText(report.coverage);
  const reachedStep1 = (report.steps[0]?.visits ?? 0) > 0;
  return (
    <div className="space-y-3">
      {report.backfill_pending && <Alert><AlertDescription>{FUNNEL_COPY.backfill}</AlertDescription></Alert>}
      {clipped && <Alert><AlertDescription>{FUNNEL_COPY.exploreClipped}</AlertDescription></Alert>}
      {reachedStep1 ? <FunnelChart steps={report.steps} /> : <p className="text-sm text-muted-foreground">{FUNNEL_COPY.noData}</p>}
      {coverage && <p className="text-xs text-muted-foreground">{coverage}</p>}
      {pageScope && <p className="text-xs text-muted-foreground">{pageScope}</p>}
    </div>
  );
}

export function FunnelsTab({ siteId }: { siteId: string }) {
  const { filters } = useDashboardFilters();
  const funnels = useFunnels(siteId);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const report = useFunnelReport(siteId, draft ? null : selected);
  const explore = useFunnelExplore(siteId);

  // Site switch: drop the selection and any open draft (same pattern as the other tabs).
  useEffect(() => { setSelected(null); setDraft(null); explore.reset(); }, [siteId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!funnels.data) return;
    if (!selected || !funnels.data.some((f) => f.id === selected)) setSelected(funnels.data[0]?.id ?? null);
  }, [funnels.data, selected]);

  const problem = draft ? validateSteps(draft.steps) : null;
  const nameMissing = draft ? draft.funnel_name.trim() === '' : false;

  const closeDraft = () => { setDraft(null); explore.reset(); funnels.save.reset(); funnels.remove.reset(); };
  const startNew = () => { closeDraft(); setDraft({ funnel_name: '', steps: [newStep(), newStep()] }); };
  const startEdit = (f: SavedFunnel) => { closeDraft(); setDraft({ id: f.id, funnel_name: f.funnel_name, steps: f.steps }); };
  const saveDraft = async () => {
    if (!draft || problem || nameMissing) return;
    try {
      // Ruling F5: page paths are cleaned like funnel_clean_path before they are stored.
      const id = await funnels.save.mutateAsync({ ...draft, steps: cleanSteps(draft.steps) });
      closeDraft();
      setSelected(id);
    } catch {
      // Shown below from funnels.save.error.
    }
  };
  const deleteDraft = async (id: string) => {
    try {
      await funnels.remove.mutateAsync(id);
      closeDraft();
      setSelected(null);
    } catch {
      // Shown below from funnels.remove.error.
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Funnels</CardTitle>
            <CardDescription>{FUNNEL_COPY.subtitle}</CardDescription>
          </div>
          {!draft && <Button size="sm" onClick={startNew}>New funnel</Button>}
        </CardHeader>
        <CardContent className="space-y-4">
          {funnels.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : funnels.error ? (
            <p className="text-sm text-destructive">Could not load funnels: {(funnels.error as Error).message}</p>
          ) : !funnels.data?.length && !draft ? (
            <p className="text-sm text-muted-foreground">{FUNNEL_COPY.empty}</p>
          ) : !draft && (
            <div className="flex flex-wrap gap-2">
              {funnels.data!.map((f) => (
                <Button key={f.id} size="sm" variant={f.id === selected ? 'default' : 'outline'} onClick={() => setSelected(f.id)}>
                  {f.funnel_name}
                </Button>
              ))}
            </div>
          )}

          {draft && (
            <div className="space-y-4">
              <Input aria-label="Funnel name" placeholder="Funnel name" value={draft.funnel_name}
                onChange={(e) => setDraft({ ...draft, funnel_name: e.target.value })} />
              <FunnelStepEditor steps={draft.steps} onChange={(steps) => setDraft({ ...draft, steps })} />
              {(problem || nameMissing) && <p className="text-sm text-destructive">{problem ?? 'The funnel needs a name.'}</p>}
              {funnels.save.error && <p className="text-sm text-destructive">Could not save: {(funnels.save.error as Error).message}</p>}
              {funnels.remove.error && <p className="text-sm text-destructive">Could not delete: {(funnels.remove.error as Error).message}</p>}
              {explore.error && <p className="text-sm text-destructive">Exploration failed: {(explore.error as Error).message}</p>}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={!!problem || nameMissing || funnels.save.isPending} onClick={saveDraft}>Save</Button>
                <Button size="sm" variant="outline" disabled={!!problem || explore.isPending}
                  onClick={() => explore.mutate({ steps: draft.steps, from: filters.from, to: filters.to })}>
                  Explore without saving
                </Button>
                <Button size="sm" variant="ghost" onClick={closeDraft}>Cancel</Button>
                {draft.id && (
                  <Button size="sm" variant="ghost" className="ml-auto text-destructive"
                    disabled={funnels.remove.isPending} onClick={() => deleteDraft(draft.id!)}>
                    Delete funnel
                  </Button>
                )}
              </div>
              {explore.isPending && <Skeleton className="h-72 w-full" />}
              {explore.data && <ReportView report={explore.data.report} clipped={explore.data.clipped} />}
            </div>
          )}
        </CardContent>
      </Card>

      {!draft && selected && (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <CardTitle>{funnels.data?.find((f) => f.id === selected)?.funnel_name}</CardTitle>
            <Button size="sm" variant="outline"
              onClick={() => { const f = funnels.data?.find((x) => x.id === selected); if (f) startEdit(f); }}>
              Edit
            </Button>
          </CardHeader>
          <CardContent>
            {report.isLoading ? (
              <Skeleton className="h-72 w-full" />
            ) : report.error ? (
              <p className="text-sm text-destructive">Could not load the funnel: {(report.error as Error).message}</p>
            ) : report.data && <ReportView report={report.data} />}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
