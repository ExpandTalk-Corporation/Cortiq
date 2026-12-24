// Data coverage per day in the Measurement health tab (spec 2026-12-16 §16).
import { LoadError } from '@/components/dashboard/LoadError';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { COVERAGE_DAYS, useCoverageDays } from '@/hooks/useCoverageDays';
import { coverageSentence, dayLabel, inUse } from '@/lib/coverageDays';
import type { Coverage } from '../../../../supabase/functions/_shared/measurement-intel/series.ts';

const CELL: Record<Coverage, string> = {
  measured: 'bg-green-600',
  not_measured: 'border-2 border-red-600 bg-transparent',
  unknown: 'border border-dashed border-muted-foreground bg-transparent',
};
const LEGEND: [Coverage, string][] = [['measured', 'Measured'], ['not_measured', 'Not measured'], ['unknown', 'No signal']];

export function CoverageDays({ siteId }: { siteId: string }) {
  const { timeZone } = useDashboardFilters();
  const { data, isLoading, error, refetch } = useCoverageDays(siteId, timeZone);
  if (error) return <LoadError error={error} onRetry={refetch} what="data coverage" />;
  if (isLoading || !data) return <div className="rounded-lg border p-4 text-sm text-muted-foreground">Checking data coverage…</div>;

  const used = data.filter((s) => inUse(s.summary));
  const unused = data.filter((s) => !inUse(s.summary));
  return (
    <section className="rounded-lg border text-sm" aria-labelledby="coverage-days-heading">
      <div className="space-y-1 border-b p-3">
        <h3 id="coverage-days-heading" className="font-medium">Data coverage, last {COVERAGE_DAYS} days</h3>
        <p className="text-muted-foreground">One box per day, oldest first. Days that were not measured are missing from your reports. They are not zero.</p>
        <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          {LEGEND.map(([state, label]) => (
            <li key={state} className="flex items-center gap-1.5"><span aria-hidden="true" className={`h-3 w-3 rounded-sm ${CELL[state]}`} />{label}</li>
          ))}
        </ul>
      </div>
      {used.length === 0 && <p className="p-3 text-muted-foreground">No signal has been measured in this period. Check the installation under Setup.</p>}
      {used.map(({ key, label, summary }) => (
        <div key={key} className="space-y-2 border-b p-3 last:border-0">
          <p><span className="font-medium">{label}</span> <span className="text-muted-foreground">{coverageSentence(summary)}</span></p>
          <div className="flex gap-0.5" aria-hidden="true">
            {summary.days.map((d) => <span key={d.day} title={dayLabel(d)} className={`h-5 min-w-0 flex-1 rounded-sm ${CELL[d.state]}`} />)}
          </div>
          {summary.notMeasured > 0 && (
            <p className="text-xs text-muted-foreground">
              Not measured: {summary.days.filter((d) => d.state === 'not_measured').map((d) => d.day).join(', ')}
            </p>
          )}
        </div>
      ))}
      {used.length > 0 && unused.length > 0 && (
        <p className="p-3 text-xs text-muted-foreground">Nothing measured in the period, so not shown: {unused.map((s) => s.label.toLowerCase()).join(', ')}.</p>
      )}
    </section>
  );
}
