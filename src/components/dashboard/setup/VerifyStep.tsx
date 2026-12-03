// Last guide step: polls measurement health until the first data arrives.
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { useMeasurementHealth } from '@/hooks/useMeasurementHealth';
import { setupMode } from '@/lib/setupMode';
import { SIGNALS } from '../../../../supabase/functions/_shared/measurement-health.ts';

const POLL_MS = 15_000;

interface VerifyStepProps {
  siteId: string;
  onNavigate?: (tab: string) => void;
  onFinish?: () => void;
}

export function VerifyStep({ siteId, onNavigate, onFinish }: VerifyStepProps) {
  const health = useMeasurementHealth(siteId);
  const { refetch } = health;
  const uptime = health.data?.checks.find((c) => c.key === 'uptime')?.evidence;
  const live = setupMode({ signals: health.data?.signals, snippetSeenAt: uptime?.snippet_seen_at ?? null }) === 'status';

  useEffect(() => {
    if (live) return;
    const t = setInterval(() => { refetch(); }, POLL_MS);
    return () => clearInterval(t);
  }, [live, refetch]);

  const arrived = (health.data?.signals ?? []).filter((s) => s.count_28d > 0);

  if (!live) {
    return (
      <div className="space-y-3 text-sm">
        <p className="flex items-center gap-2 font-medium"><Loader2 className="h-4 w-4 animate-spin" /> Waiting for the first data…</p>
        <ul className="list-disc pl-5 text-xs text-muted-foreground space-y-1">
          <li>Open the site in a new window and load a page. With a banner, accept statistics first: nothing is sent before that.</li>
          <li>Aggregate-only installs count the page view straight away.</li>
          <li>The home page is also checked for the snippet every 5 minutes.</li>
        </ul>
        <p className="text-xs text-muted-foreground">Nothing after a few minutes?{' '}
          <Link to="/tracking-check/new" className="underline">Run Tracking Check</Link> on the site: it shows what loads,
          what the banner does and what is blocked.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2">
        <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0" />
        <div>
          <p className="font-medium">Done — CortIQ is receiving data</p>
          <p className="text-xs text-muted-foreground">
            {arrived.length
              ? arrived.map((s) => SIGNALS[s.signal]).join(', ')
              : 'The snippet is on the home page.'}
          </p>
        </div>
      </div>
      <div className="rounded-md border p-3 space-y-2">
        <p className="text-sm font-medium">Optional: where do you operate?</p>
        <p className="text-xs text-muted-foreground">Tell CortIQ which markets you serve, so it can show which rules
          would apply to visitors from each one. CortIQ's technical defaults, not legal advice.</p>
        <Button size="sm" variant="outline" onClick={() => onNavigate?.('markets')}>Set market rules →</Button>
      </div>
      {onFinish && <Button onClick={onFinish}>Go to the status view</Button>}
    </div>
  );
}
