// Setup guide for a site that has not sent data yet (spec 2026-12-04): site → platform → consent → install → verify.
import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Check } from 'lucide-react';
import { TrackingSnippetSetup } from '@/components/dashboard/TrackingSnippetSetup';
import { ServerSideSetup } from '@/components/dashboard/ServerSideSetup';
import PluginDownloader from '@/components/PluginDownloader';
import { PlatformStep } from './PlatformStep';
import { VerifyStep } from './VerifyStep';
import { readStoredSetup, writeStoredSetup, type SetupPlatform, type SetupStep } from '@/lib/setupMode';
import type { BannerLanguage, ConsentSetup } from '@/lib/trackingSnippet';
import type { Site } from '@/types/dashboard';

const STEPS: { step: SetupStep; label: string }[] = [
  { step: 1, label: 'Site' },
  { step: 2, label: 'Platform' },
  { step: 3, label: 'Consent' },
  { step: 4, label: 'Install' },
  { step: 5, label: 'Verify' },
];

type SiteSetupFields = Site & {
  aggregate_measurement?: boolean;
  tracking_mode?: string;
  consent_setup?: ConsentSetup | null;
  banner_language?: BannerLanguage;
};

interface SetupWizardProps {
  site: Site;
  /** Open on this step (the status view's "Change installation" opens step 2). */
  initialStep?: SetupStep;
  /** Leaves the guide for the status view; shown when the site already has data. */
  onShowStatus?: () => void;
  onNavigate?: (tab: string) => void;
}

function Code({ children }: { children: string }) {
  return <code className="bg-muted text-foreground px-1 rounded break-all">{children}</code>;
}

export function SetupWizard({ site, initialStep, onShowStatus, onNavigate }: SetupWizardProps) {
  const stored = readStoredSetup(site.id);
  const [platform, setPlatform] = useState<SetupPlatform | undefined>(stored.platform);
  const [step, setStep] = useState<SetupStep>(initialStep ?? stored.step ?? 2);
  const [ready, setReady] = useState(false);
  const onReadyChange = useCallback((r: boolean) => setReady(r), []);

  useEffect(() => { writeStoredSetup(site.id, { platform, step }); }, [site.id, platform, step]);

  // Derive from THIS deployment's env/origin — never hardcode cortiq.se or the Supabase host.
  const apiBase = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
  const origin = window.location.origin;
  const s = site as SiteSetupFields;

  const canNext = step === 2 ? !!platform : step === 3 ? ready : step === 4;
  const snippetStep = (step === 3 || (step === 4 && platform !== 'wordpress'));

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle>Get started with {site.domain}</CardTitle>
            <CardDescription>Five steps. Your choices are saved as you go.</CardDescription>
          </div>
          {onShowStatus && <Button variant="ghost" size="sm" onClick={onShowStatus}>Back to status</Button>}
        </div>
        <ol className="flex flex-wrap gap-2 pt-2" aria-label="Setup steps">
          {STEPS.map(({ step: n, label }) => (
            <li key={n} aria-current={n === step ? 'step' : undefined}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${
                n === step ? 'border-primary bg-primary/10 font-medium' : n < step ? 'text-muted-foreground' : 'text-muted-foreground/70'}`}>
              {n < step ? <Check className="h-3 w-3" /> : <span>{n}</span>}
              {label}
            </li>
          ))}
        </ol>
      </CardHeader>

      <CardContent className="space-y-6">
        {step === 2 && <PlatformStep value={platform} onChange={setPlatform} />}

        {step === 3 && platform === 'wordpress' && (
          <div className="rounded-md border p-3 text-sm space-y-1">
            <p className="font-medium">The WordPress plugin has its own settings</p>
            <p className="text-xs text-muted-foreground">Choose here first; this records your policy confirmation and
              sets the site's tracking mode in CortIQ. Then set the same in WordPress under Settings → CortIQ:
              Privacy → "Show cookie consent banner" (off if another plugin handles consent), Tracking mode, and
              Aggregate measurement.</p>
          </div>
        )}

        {step === 4 && platform === 'wordpress' && (
          <div className="space-y-4">
            <PluginDownloader trackingId={site.tracking_id} />
            <ol className="text-sm space-y-1 list-decimal list-inside">
              <li>Remove any older CortIQ or Heatmap plugin, then upload and activate this one.</li>
              <li>Go to Settings → CortIQ.</li>
              <li>Site ID: <Code>{site.id}</Code></li>
              <li>Tracking ID: <Code>{site.tracking_id}</Code></li>
              <li>Set consent and tracking mode as in the previous step. Server-side agent measurement is on by default.</li>
            </ol>
          </div>
        )}

        {snippetStep && (
          <TrackingSnippetSetup
            key={site.id}
            view={step === 3 ? 'consent' : 'install'}
            platform={platform}
            onReadyChange={onReadyChange}
            siteId={site.id}
            trackingKey={site.tracking_id}
            aggregateMeasurement={s.aggregate_measurement === true}
            trackingMode={s.tracking_mode === 'cookieless' ? 'cookieless' : 'full'}
            consentSetup={s.consent_setup ?? null}
            bannerLanguage={s.banner_language ?? 'auto'}
            apiBase={apiBase}
            scriptOrigin={origin}
          />
        )}

        {step === 4 && (platform === 'ai' || platform === 'headless') && (
          <div className="space-y-2 border-t pt-4">
            <p className="text-sm font-medium">Recommended: server-side agent measurement</p>
            <p className="text-xs text-muted-foreground">AI crawlers and agents rarely run JavaScript. An adapter on your
              host reports them without anything in the visitor's browser.{platform === 'ai'
                ? ' Pick your host below and give the code to the AI tool as well.' : ''}</p>
            <ServerSideSetup siteId={site.id} trackingKey={site.tracking_id} apiBase={apiBase} origin={origin} />
          </div>
        )}

        {step === 5 && <VerifyStep siteId={site.id} onNavigate={onNavigate} onFinish={onShowStatus} />}

        <div className="flex justify-between border-t pt-4">
          <Button variant="outline" disabled={step <= 2} onClick={() => setStep((step - 1) as SetupStep)}>Back</Button>
          {step < 5 && (
            <Button disabled={!canNext} onClick={() => setStep((step + 1) as SetupStep)}>
              {step === 4 ? 'I have installed it' : 'Next'}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
