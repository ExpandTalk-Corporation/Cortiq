import React from 'react';
import { Bot, Quote, Sparkles, Radar } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { useAIBotTracking } from '@/hooks/useAIBotTracking';
import { useAISearchTraffic } from '@/hooks/useAISearchTraffic';
import { useAcquisitionReadiness } from '@/hooks/useAcquisitionReadiness';
import { LoadError } from '@/components/dashboard/LoadError';
import { aiVisitsStatus } from '@/lib/aiMeasurement';

// AI KPIs from CortIQ's own bot and AI-referral data (was the separate "AI KPI overview" tab).
// Global date range only; the URL filter and segments do not apply.
export function AIKpiSection({ siteId, onNavigate }: { siteId: string; onNavigate?: (tab: string) => void }) {
  const { filters, timeZone } = useDashboardFilters();
  const range = { from: filters.from, to: filters.to };
  const { data: bots, isLoading: botsLoading, error: botsError, refetch: refetchBots } = useAIBotTracking(siteId, range);
  // CortIQ's own AI-referred visits (after analytics consent), not GA4.
  const { data: traffic, isLoading: trafficLoading, error: trafficError, refetch: refetchTraffic } = useAISearchTraffic(siteId, { ...range, tz: timeZone });
  const { data: readiness, isLoading: readinessLoading, error: readinessError, refetch: refetchReadiness } = useAcquisitionReadiness(siteId);
  const error = botsError ?? trafficError ?? readinessError;

  // Without consented visits (and, for bots, without server hits) a zero is missing data, not an observed zero.
  const consentedVisits = readiness?.recent.sessions === false ? 0 : 1;
  const measured = (currentAi: number) => aiVisitsStatus({ currentAi, consentedVisits, serverHits: 0 }) === 'measured';
  const botsMeasured = measured(bots?.totalTraffic ?? 0);
  const visitsMeasured = measured(traffic?.totalSessions ?? 0);
  const botsHow = 'Set up server-side measurement or a consent banner to count these';

  const topPlatform = traffic?.platforms[0];
  const cards = [
    { icon: <Bot className="h-4 w-4" />, label: 'AI bot traffic', value: botsMeasured ? bots?.totalTraffic ?? 0 : null, loading: botsLoading || readinessLoading,
      note: botsMeasured ? 'Requests from AI crawlers and agents' : botsHow, tab: botsMeasured ? 'ai-bots' : 'server-logs' },
    { icon: <Quote className="h-4 w-4" />, label: 'Citation crawler requests', value: botsMeasured ? bots?.citationRequests ?? 0 : null, loading: botsLoading || readinessLoading,
      note: botsMeasured ? 'AI search indexing; not whether an answer cited you' : botsHow, tab: botsMeasured ? 'ai-bots' : 'server-logs' },
    { icon: <Sparkles className="h-4 w-4" />, label: 'AI-referred sessions', value: visitsMeasured ? traffic?.totalSessions ?? 0 : null, loading: trafficLoading || readinessLoading,
      note: !visitsMeasured ? 'Install the tracking script and a consent banner to count these'
        : topPlatform ? `Most from ${topPlatform.name}` : 'Visits from AI assistants, after consent', tab: visitsMeasured ? 'ai' : 'setup' },
    { icon: <Radar className="h-4 w-4" />, label: 'AI bots detected', value: botsMeasured ? bots?.botBreakdown?.length ?? 0 : null, loading: botsLoading || readinessLoading,
      note: botsMeasured ? 'Distinct bots seen in the period' : botsHow, tab: botsMeasured ? 'ai-bots' : 'server-logs' },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">AI traffic</CardTitle>
        <CardDescription>From CortIQ bot tracking and AI referrals. Uses the date range only.</CardDescription>
      </CardHeader>
      {error ? (
        <CardContent><LoadError error={error} onRetry={() => { refetchBots(); refetchTraffic(); refetchReadiness(); }} /></CardContent>
      ) : <CardContent className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {cards.map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={() => onNavigate?.(c.tab)}
            className="flex flex-col gap-1 rounded-md border p-4 text-left hover:bg-muted/40 disabled:cursor-default"
            disabled={!onNavigate}
          >
            <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">{c.icon}{c.label}</span>
            <span className={c.value === null && !c.loading ? 'text-lg font-semibold text-muted-foreground' : 'text-2xl font-semibold tabular-nums'}>
              {c.loading ? '…' : c.value === null ? 'Not measured' : c.value.toLocaleString('en-US')}
            </span>
            <span className="text-xs text-muted-foreground">{c.note}</span>
          </button>
        ))}
      </CardContent>}
    </Card>
  );
}
