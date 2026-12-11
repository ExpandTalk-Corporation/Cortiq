// Setup tab (spec 2026-12-04): a guide for a site with no data, a status view once data arrives.
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useSites, type SitePatch } from '@/hooks/useSites';
import { useSetupState } from '@/hooks/useSetupState';
import { SetupWizard } from '@/components/dashboard/setup/SetupWizard';
import { SetupStatus } from '@/components/dashboard/setup/SetupStatus';
import { AddSiteForm } from '@/components/dashboard/AddSiteForm';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { SetupStep } from '@/lib/setupMode';
import type { Site } from '@/types/dashboard';

interface SetupTabProps {
  selectedSite: Site | null;
  onSiteDeleted?: () => void;
  onSiteUpdated?: (patch: SitePatch) => void;
  onNavigate?: (tab: string) => void;
}

export function SetupTab({ selectedSite, onSiteDeleted, onSiteUpdated, onNavigate }: SetupTabProps) {
  const { loadSites, deleteSite } = useSites();
  if (!selectedSite) {
    return (
      <Card>
        <CardHeader><CardTitle>Add your first site</CardTitle></CardHeader>
        <CardContent><AddSiteForm onSiteAdded={loadSites} /></CardContent>
      </Card>
    );
  }
  // Keyed by site: a site switch starts from that site's own mode.
  return <SiteSetup key={selectedSite.id} site={selectedSite} loadSites={loadSites} deleteSite={deleteSite}
    onSiteDeleted={onSiteDeleted} onSiteUpdated={onSiteUpdated} onNavigate={onNavigate} />;
}

type View = { kind: 'guide'; step?: SetupStep } | { kind: 'status' };

interface SiteSetupProps {
  site: Site;
  loadSites: () => void;
  deleteSite: (site: Site) => Promise<boolean>;
  onSiteDeleted?: () => void;
  onSiteUpdated?: (patch: SitePatch) => void;
  onNavigate?: (tab: string) => void;
}

function SiteSetup({ site, loadSites, deleteSite, onSiteDeleted, onSiteUpdated, onNavigate }: SiteSetupProps) {
  const { mode, loading, health } = useSetupState(site.id);
  // Fixed once the first answer is in, so the guide does not jump to the status view mid-verify.
  const [view, setView] = useState<View | null>(null);
  useEffect(() => { if (!loading && view === null) setView({ kind: mode }); }, [loading, mode, view]);
  const current: View | null = view ?? (loading ? null : { kind: mode });

  if (!current) {
    return <div className="flex items-center gap-2 text-sm text-muted-foreground p-6"><Loader2 className="h-4 w-4 animate-spin" /> Checking {site.domain}…</div>;
  }

  if (current.kind === 'guide') {
    return (
      <SetupWizard
        site={site}
        initialStep={current.step}
        onNavigate={onNavigate}
        onShowStatus={() => setView({ kind: 'status' })}
      />
    );
  }

  return (
    <SetupStatus
      site={site}
      health={health}
      onChangeInstall={() => setView({ kind: 'guide', step: 2 })}
      onNavigate={onNavigate}
      onSitesChanged={loadSites}
      deleteSite={deleteSite}
      onSiteDeleted={onSiteDeleted}
      onSiteUpdated={onSiteUpdated}
    />
  );
}
