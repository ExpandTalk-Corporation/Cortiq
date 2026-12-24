// The detector's incidents while it runs in shadow mode: platform admins only, to review before owners see any.
import { Badge } from '@/components/ui/badge';
import { LoadError } from '@/components/dashboard/LoadError';
import { usePlatformAdmin } from '@/hooks/usePlatformAdmin';
import { useShadowIncidents } from '@/hooks/useShadowIncidents';
import { INCIDENT_LABEL, SUPPORT_LABEL, anomalySentence } from '@/lib/incidentCopy';

export function ShadowIncidents({ siteId }: { siteId: string }) {
  const admin = usePlatformAdmin();
  const { data, error, refetch } = useShadowIncidents(siteId, admin);
  if (!admin) return null;
  if (error) return <LoadError error={error} onRetry={refetch} what="incidents" />;
  if (!data) return null;
  return (
    <section className="rounded-lg border text-sm" aria-labelledby="shadow-incidents-heading">
      <div className="space-y-1 border-b p-3">
        <h3 id="shadow-incidents-heading" className="flex items-center gap-2 font-medium">Unusual changes <Badge variant="outline">Admin preview</Badge></h3>
        <p className="text-muted-foreground">Found automatically by comparing each day with the site's own history. Causes are suggestions. Site owners do not see this yet.</p>
      </div>
      {data.length === 0 && <p className="p-3 text-muted-foreground">No unusual changes found so far.</p>}
      <ul className="divide-y">
        {data.map((i) => (
          <li key={i.id} className="space-y-1 p-3">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{INCIDENT_LABEL[i.headline_cause]}</span>
              <span className="text-muted-foreground">{i.day_from === i.day_to ? i.day_from : `${i.day_from} to ${i.day_to}`}</span>
              <Badge variant={i.status === 'open' ? 'secondary' : 'outline'}>{i.status === 'open' ? 'Open' : 'Resolved'}</Badge>
            </p>
            <p className="text-muted-foreground">{SUPPORT_LABEL[i.headline_support]}</p>
            <ul className="list-disc pl-5 text-muted-foreground">
              {i.measurement_anomalies.map((a) => <li key={`${a.series}-${a.kind}-${a.observed}`}>{anomalySentence(a)}</li>)}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
