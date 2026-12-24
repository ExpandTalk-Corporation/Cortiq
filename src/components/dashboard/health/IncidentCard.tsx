// One incident: what changed, the likely cause, and on request the chart, the evidence and what to do next.
import { useState } from 'react';
import { AlertTriangle, Check, ChevronDown, Minus } from 'lucide-react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Badge } from '@/components/ui/badge';
import { LoadError } from '@/components/dashboard/LoadError';
import { useIncidentDetails, type IncidentAnomaly, type ShadowIncident } from '@/hooks/useShadowIncidents';
import { INCIDENT_LABEL, SUPPORT_LABEL, anomalySentence, evidenceList, incidentPoints, nextStep, smallCount, type EvidenceRole } from '@/lib/incidentCopy';
import { SERIES, type SeriesKey, type SeriesPoint } from '../../../../supabase/functions/_shared/measurement-intel/series.ts';

const ROLE: Record<EvidenceRole, { icon: typeof Check; label: string; className: string }> = {
  for: { icon: Check, label: 'Supports the cause', className: 'text-emerald-600' },
  against: { icon: AlertTriangle, label: 'Speaks against the cause', className: 'text-amber-600' },
  context: { icon: Minus, label: 'Also seen', className: 'text-muted-foreground' },
};

function IncidentChart({ points, anomaly, from, to }: { points: SeriesPoint[]; anomaly: IncidentAnomaly; from: string; to: string }) {
  const rows = incidentPoints(points, anomaly);
  if (!rows.some((r) => r.value !== null)) return <p className="text-muted-foreground">No measured days to draw for this period.</p>;
  const def = SERIES[anomaly.series as SeriesKey];
  const show = (n: number) => (def?.rate ? `${Math.round(n * 100)}%` : smallCount(n));
  const gaps = rows.filter((r) => r.value === null).length;
  return (
    <figure className="space-y-1">
      <div className="h-48" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="day" tick={{ fontSize: 12 }} tickFormatter={(d: string) => d.slice(5)} minTickGap={24} />
            <YAxis tick={{ fontSize: 12 }} width={44} tickFormatter={(n: number) => (def?.rate ? `${Math.round(n * 100)}%` : n.toLocaleString('en-US'))} />
            <Tooltip formatter={(v: number | [number, number], name: string) => [Array.isArray(v) ? `${show(v[0])} to ${show(v[1])}` : show(v), name]} />
            {/* An area over a single day has no width. */}
            {from === to
              ? <ReferenceLine x={to} stroke="hsl(var(--destructive))" strokeOpacity={0.15} strokeWidth={14} />
              : <ReferenceArea x1={from} x2={to} fill="hsl(var(--destructive))" fillOpacity={0.08} />}
            <Area dataKey="band" name="Usual range" stroke="none" fill="hsl(var(--muted-foreground))" fillOpacity={0.15} isAnimationActive={false} />
            <Line dataKey="usual" name="Usual level" stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" dot={false} isAnimationActive={false} />
            <Line dataKey="value" name={def?.label ?? anomaly.series} stroke="hsl(var(--primary))" strokeWidth={2} connectNulls={false} dot={{ r: 2 }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="text-xs text-muted-foreground">
        {def?.label ?? anomaly.series} per day. The shaded days are the incident; the dashed line is the usual level.
        {gaps > 0 && ` ${gaps} ${gaps === 1 ? 'day has' : 'days have'} no measured value and ${gaps === 1 ? 'is' : 'are'} left empty, not shown as zero.`}
      </figcaption>
    </figure>
  );
}

function Details({ siteId, incident }: { siteId: string; incident: ShadowIncident }) {
  const { data, error, refetch } = useIncidentDetails(siteId, incident, true);
  if (error) return <LoadError error={error} onRetry={refetch} what="the evidence" />;
  if (!data) return <p className="text-muted-foreground">Loading…</p>;
  const evidence = evidenceList(incident.headline_cause, data.hypotheses, data.evidence);
  const lead = incident.measurement_anomalies[0];
  return (
    <div className="space-y-3 pt-2">
      {lead && <IncidentChart points={data.points} anomaly={lead} from={incident.day_from} to={incident.day_to} />}
      <div>
        <p className="font-medium">Evidence</p>
        {evidence.length === 0 && <p className="text-muted-foreground">Nothing else changed in these days.</p>}
        <ul className="space-y-1">
          {evidence.map((e) => {
            const { icon: Icon, label, className } = ROLE[e.role];
            return (
              <li key={e.id} className="flex gap-2">
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${className}`} aria-hidden="true" />
                <span><span className="sr-only">{label}: </span>{e.text}</span>
              </li>
            );
          })}
        </ul>
      </div>
      <p><span className="font-medium">Next step:</span> {nextStep(incident.headline_cause, data.evidence)}</p>
      {data.seq > 1 && <p className="text-xs text-muted-foreground">The assessment has been updated {data.seq - 1} {data.seq === 2 ? 'time' : 'times'} as new days came in.</p>}
    </div>
  );
}

export function IncidentCard({ siteId, incident: i }: { siteId: string; incident: ShadowIncident }) {
  const [open, setOpen] = useState(false);
  const id = `incident-${i.id}`;
  return (
    <li className="space-y-1 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{INCIDENT_LABEL[i.headline_cause]}</span>
        <span className="text-muted-foreground">{i.day_from === i.day_to ? i.day_from : `${i.day_from} to ${i.day_to}`}</span>
        <Badge variant={i.status === 'open' ? 'secondary' : 'outline'}>{i.status === 'open' ? 'Open' : 'Resolved'}</Badge>
      </div>
      <p className="text-muted-foreground">{SUPPORT_LABEL[i.headline_support]}</p>
      <ul className="list-disc pl-5 text-muted-foreground">
        {i.measurement_anomalies.map((a) => <li key={a.id}>{anomalySentence(a)}</li>)}
      </ul>
      <button type="button" className="inline-flex items-center gap-1 text-primary hover:underline" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        {open ? 'Hide chart and evidence' : 'Show chart and evidence'}
      </button>
      <div id={id}>{open && <Details siteId={siteId} incident={i} />}</div>
    </li>
  );
}
