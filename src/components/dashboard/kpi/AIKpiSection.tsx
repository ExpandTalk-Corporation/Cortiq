import React from 'react';
import { Bot, Quote, Sparkles, Radar } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { useAIBotTracking } from '@/hooks/useAIBotTracking';
import { useAITraffic } from '@/hooks/useAITraffic';

// AI KPIs from CortIQ's own bot and AI-referral data (was the separate "AI KPI overview" tab).
// Global date range only; the URL filter and segments do not apply.
export function AIKpiSection({ siteId, onNavigate }: { siteId: string; onNavigate?: (tab: string) => void }) {
  const { filters } = useDashboardFilters();
  const range = { from: filters.from, to: filters.to };
  const { data: bots, isLoading: botsLoading } = useAIBotTracking(siteId, range);
  const { data: traffic, loading: trafficLoading } = useAITraffic(siteId, range);

  const topPlatform = [...(traffic?.platforms ?? [])].sort((a, b) => b.sessions - a.sessions)[0];
  const cards = [
    { icon: <Bot className="h-4 w-4" />, label: 'AI bot traffic', value: bots?.totalTraffic ?? 0, loading: botsLoading,
      note: 'Requests from AI crawlers and agents', tab: 'ai-bots' },
    { icon: <Quote className="h-4 w-4" />, label: 'Citation crawler requests', value: bots?.citationRequests ?? 0, loading: botsLoading,
      note: 'AI search indexing; not whether an answer cited you', tab: 'ai-bots' },
    { icon: <Sparkles className="h-4 w-4" />, label: 'AI-referred sessions', value: traffic?.totalSessions ?? 0, loading: trafficLoading,
      note: topPlatform ? `Most from ${topPlatform.platform}` : 'Visits from AI assistants', tab: 'ai' },
    { icon: <Radar className="h-4 w-4" />, label: 'AI bots detected', value: bots?.botBreakdown?.length ?? 0, loading: botsLoading,
      note: 'Distinct bots seen in the period', tab: 'ai-bots' },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">AI traffic</CardTitle>
        <CardDescription>From CortIQ bot tracking and AI referrals. Uses the date range only.</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {cards.map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={() => onNavigate?.(c.tab)}
            className="flex flex-col gap-1 rounded-md border p-4 text-left hover:bg-muted/40 disabled:cursor-default"
            disabled={!onNavigate}
          >
            <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">{c.icon}{c.label}</span>
            <span className="text-2xl font-semibold tabular-nums">{c.loading ? '…' : c.value.toLocaleString('en-US')}</span>
            <span className="text-xs text-muted-foreground">{c.note}</span>
          </button>
        ))}
      </CardContent>
    </Card>
  );
}
