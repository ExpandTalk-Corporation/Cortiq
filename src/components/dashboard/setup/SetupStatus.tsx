// Setup tab status view for a site that sends data (spec 2026-12-04): sources, installed version, consent,
// next steps and the site's own settings.
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { AlertTriangle, CheckCircle2, ChevronDown, CircleHelp, MinusCircle, XCircle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import sriManifest from '@/lib/sri-manifest.json';
import { POLICY_CHECKLIST_VERSION } from '@/lib/policyChecklist';
import { useSiteJurisdiction } from '@/hooks/useSiteJurisdiction';
import { AddSiteForm } from '@/components/dashboard/AddSiteForm';
import { DeleteSiteDialog } from '@/components/dashboard/DeleteSiteDialog';
import { ServerSideSetup } from '@/components/dashboard/ServerSideSetup';
import { SiteTimeZoneSetting } from '@/components/dashboard/setup/SiteTimeZoneSetting';
import { SensitivePagesSetting } from '@/components/dashboard/setup/SensitivePagesSetting';
import type { SitePatch } from '@/hooks/useSites';
import type { useMeasurementHealth } from '@/hooks/useMeasurementHealth';
import type { Site } from '@/types/dashboard';
import {
  SIGNALS, checkSentence, trackerVersionStatus, type SignalKey, type SriManifest,
} from '../../../../supabase/functions/_shared/measurement-health.ts';

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'none';
const ICON: Record<Tone, ReactNode> = {
  ok: <CheckCircle2 className="h-4 w-4 text-green-600" aria-hidden="true" />,
  warn: <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />,
  bad: <XCircle className="h-4 w-4 text-red-600" aria-hidden="true" />,
  info: <CircleHelp className="h-4 w-4 text-muted-foreground" aria-hidden="true" />,
  none: <MinusCircle className="h-4 w-4 text-muted-foreground" aria-hidden="true" />,
};

function Row({ tone, label, children }: { tone: Tone; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 shrink-0">{ICON[tone]}</span>
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-xs text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

const SOURCES: SignalKey[] = ['page_views', 'consent_choices', 'aggregate_hits', 'server_hits'];

const CONSENT_LABEL: Record<string, string> = {
  'own-cmp': 'Own consent banner or CMP',
  'cortiq-banner': 'CortIQ consent banner',
  none: 'No banner — aggregate counts only',
};

type SiteFields = Site & { consent_setup?: string | null; tracking_mode?: string };

interface SetupStatusProps {
  site: Site;
  health: ReturnType<typeof useMeasurementHealth>;
  onChangeInstall: () => void;
  onNavigate?: (tab: string) => void;
  onSitesChanged: () => void;
  deleteSite: (site: Site) => Promise<boolean>;
  onSiteDeleted?: () => void;
  onSiteUpdated?: (patch: SitePatch) => void;
}

export function SetupStatus({ site, health, onChangeInstall, onNavigate, onSitesChanged, deleteSite, onSiteDeleted, onSiteUpdated }: SetupStatusProps) {
  const s = site as SiteFields;
  const jurisdiction = useSiteJurisdiction(site.id);
  const confirmation = useQuery({
    queryKey: ['setup-policy-confirmation', site.id],
    queryFn: async () => {
      const { data } = await supabase.from('policy_confirmations')
        .select('consent_setup, tracking_mode, checklist_version, confirmed_at')
        .eq('site_id', site.id).order('confirmed_at', { ascending: false }).limit(1).maybeSingle();
      return data;
    },
  });

  const apiBase = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
  const signals = health.data?.signals ?? [];
  const signal = (k: SignalKey) => signals.find((x) => x.signal === k);
  const uptimeCheck = health.data?.checks.find((c) => c.key === 'uptime');
  const version = uptimeCheck?.evidence?.snippet_version as string | null | undefined;
  const tracker = trackerVersionStatus(version, sriManifest as SriManifest);
  const serverHits = signal('server_hits')?.count_28d ?? 0;
  const profile = jurisdiction.data?.profile;
  const profileEmpty = jurisdiction.isSuccess && (!profile || ((profile.markets ?? []).length === 0 && !profile.establishment_country));

  const c = confirmation.data;
  const consentSetup = s.consent_setup ?? null;
  const confirmedMatches = !!c && c.consent_setup === consentSetup && c.tracking_mode === s.tracking_mode
    && c.checklist_version === POLICY_CHECKLIST_VERSION;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-4">
            <CardTitle className="text-base">Installation on {site.domain}</CardTitle>
            <Button variant="outline" size="sm" onClick={onChangeInstall}>Change installation</Button>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {SOURCES.map((k) => {
            const x = signal(k);
            const n = x?.count_7d ?? 0;
            return (
              <Row key={k} tone={n > 0 ? 'ok' : 'none'} label={SIGNALS[k]}>
                {n > 0 ? `${n.toLocaleString()} in the last 7 days` : 'None in the last 7 days'}
                {x?.last_seen ? ` · last ${new Date(x.last_seen).toLocaleString()}` : ''}
              </Row>
            );
          })}

          {uptimeCheck && uptimeCheck.status !== 'ok' && (
            <Row tone={uptimeCheck.status === 'broken' ? 'bad' : uptimeCheck.status === 'warning' ? 'warn' : 'info'} label="Site and snippet">
              {checkSentence(uptimeCheck)}
            </Row>
          )}

          <Row tone={tracker ? (tracker.status === 'ok' ? 'ok' : tracker.status === 'broken' ? 'bad' : 'warn') : 'info'} label="Installed version">
            {tracker
              ? tracker.message
              : 'Version unknown. The home page loads the auto-updating snippet from cortiq.se, a custom loader or an own copy of the tracker — or the check has not run yet. Not an error: an auto-updating snippet always gets the latest version.'}
          </Row>

          <Row tone={!consentSetup ? 'info' : consentSetup === 'none' || confirmedMatches ? 'ok' : 'warn'} label="Consent">
            {consentSetup ? CONSENT_LABEL[consentSetup] ?? consentSetup : 'Not chosen in the dashboard'}
            {consentSetup !== 'none' && ` · ${s.tracking_mode === 'cookieless' ? 'Cookieless' : 'Full'} mode`}
            {consentSetup && consentSetup !== 'none' && (confirmedMatches
              ? ` · policy confirmed ${new Date(c!.confirmed_at).toLocaleDateString()}`
              : ' · policy not confirmed for these choices')}
          </Row>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Next steps</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {serverHits === 0 && (
            <Collapsible>
              <div className="flex items-center justify-between gap-4">
                <p>No server-side hits in 28 days. AI crawlers and agents rarely run JavaScript: add an adapter on your host.</p>
                <CollapsibleTrigger asChild><Button size="sm" variant="outline">Set up</Button></CollapsibleTrigger>
              </div>
              <CollapsibleContent className="pt-3">
                <ServerSideSetup siteId={site.id} trackingKey={site.tracking_id} apiBase={apiBase} origin={window.location.origin} />
              </CollapsibleContent>
            </Collapsible>
          )}
          {profileEmpty && (
            <div className="flex items-center justify-between gap-4">
              <p>Where do you operate? Pick your markets to see which rules would apply to their visitors.</p>
              <Button size="sm" variant="outline" onClick={() => onNavigate?.('markets')}>Set market rules</Button>
            </div>
          )}
          {(!tracker || tracker.status !== 'ok') && (
            <div className="flex items-center justify-between gap-4">
              <p>{tracker
                ? 'A newer tracker is available. Update the plugin, or copy the snippet again.'
                : 'Using a custom loader or an own copy? Moving to the standard snippet keeps the site on the latest tracker. AI-built sites get a ready prompt.'}</p>
              <Button size="sm" variant="outline" onClick={onChangeInstall}>Open the guide</Button>
            </div>
          )}
          {serverHits > 0 && !profileEmpty && tracker?.status === 'ok' && (
            <p className="text-muted-foreground">Nothing to do right now.</p>
          )}
        </CardContent>
      </Card>

      <Collapsible>
        <Card>
          <CollapsibleTrigger asChild>
            <CardHeader className="cursor-pointer hover:bg-muted/50 py-4">
              <CardTitle className="text-base flex items-center justify-between">Site settings <ChevronDown className="h-4 w-4" /></CardTitle>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent className="space-y-3 text-sm">
              <div>Site ID: <code className="bg-muted px-1 rounded break-all">{site.id}</code></div>
              <div>Tracking ID: <code className="bg-muted px-1 rounded break-all">{site.tracking_id}</code></div>
              <div className="pt-3 border-t"><SiteTimeZoneSetting site={site} onSiteUpdated={onSiteUpdated} /></div>
              <div className="pt-3 border-t empty:hidden"><SensitivePagesSetting site={site} onSiteUpdated={onSiteUpdated} /></div>
              <div className="pt-3 border-t border-destructive/20">
                <p className="text-muted-foreground mb-2">Danger zone — permanently delete{' '}
                  <span className="font-medium text-foreground">{site.domain}</span> and all of its data.</p>
                <DeleteSiteDialog site={site} deleteSite={deleteSite} onDeleted={() => { onSitesChanged(); onSiteDeleted?.(); }} />
              </div>
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>

      <Collapsible>
        <Card>
          <CollapsibleTrigger asChild>
            <CardHeader className="cursor-pointer hover:bg-muted/50 py-4">
              <CardTitle className="text-base flex items-center justify-between">Add another site <ChevronDown className="h-4 w-4" /></CardTitle>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent><AddSiteForm onSiteAdded={onSitesChanged} /></CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
    </div>
  );
}
