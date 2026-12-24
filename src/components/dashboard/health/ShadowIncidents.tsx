// The detector's incidents while it runs in shadow mode: platform admins only, to review before owners see any.
import { Badge } from '@/components/ui/badge';
import { LoadError } from '@/components/dashboard/LoadError';
import { usePlatformAdmin } from '@/hooks/usePlatformAdmin';
import { useShadowIncidents } from '@/hooks/useShadowIncidents';
import { IncidentCard } from './IncidentCard';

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
          <IncidentCard key={i.id} siteId={siteId} incident={i} />
        ))}
      </ul>
    </section>
  );
}
