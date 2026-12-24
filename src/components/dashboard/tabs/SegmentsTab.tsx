import React, { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Users, Monitor, Smartphone, Globe, Target, AlertTriangle, ChevronRight, BarChart3, PieChart } from 'lucide-react';
import type { Site } from '@/types/dashboard';
import { useSegmentAnalytics, type SegmentMetric } from '@/hooks/useSegmentAnalytics';
import { useGASegmentAnalytics, type GASegment, type GASegmentKey } from '@/hooks/useGASegmentAnalytics';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { conversionRateMetric, countVarianceLevels, varianceLevel, type VarianceLevel } from '@/lib/segmentStats';
import { signedPercent } from '@/lib/metrics';
import { LoadError } from '@/components/dashboard/LoadError';
import { NotMeasured } from '@/components/dashboard/NotMeasured';
import { VendorDaysNote } from '@/components/dashboard/VendorDaysNote';

interface SegmentsTabProps {
  selectedSite: Site;
}

const LEVELS: { level: VarianceLevel; label: string; dot: string; box: string }[] = [
  { level: 'high', label: 'High variance', dot: 'bg-destructive', box: 'bg-destructive/10 border-destructive/20' },
  { level: 'medium', label: 'Medium variance', dot: 'bg-warning', box: 'bg-warning/10 border-warning/20' },
  { level: 'low', label: 'Low variance', dot: 'bg-success', box: 'bg-success/10 border-success/20' },
];

const minutes = (seconds: number | null) => (seconds === null ? null : `Ø ${(seconds / 60).toFixed(1)} min`);
const CATEGORIES: { key: GASegmentKey; label: string; title: string; icon: typeof Globe; detail: (s: GASegment) => string | null }[] = [
  { key: 'channel', label: 'Traffic Sources', title: 'Traffic Source Segments', icon: Globe, detail: (s) => minutes(s.avgSessionDuration) },
  { key: 'behavior', label: 'User Behavior', title: 'User Behavior Segment', icon: Users, detail: (s) => `${s.conversionRate.toFixed(2)}% conversion` },
  { key: 'device', label: 'Devices & Tech', title: 'Device Segments', icon: Monitor,
    detail: (s) => (s.bounceRate === null ? 'Bounce rate not measured' : `${s.bounceRate.toFixed(1)}% bounce`) },
  { key: 'geo', label: 'Geographic', title: 'Geographic Segments', icon: Target, detail: (s) => minutes(s.avgSessionDuration) },
];

const getVarianceColor = (variance: number) =>
  variance > 20 ? 'text-success font-medium' : variance < -20 ? 'text-destructive font-medium' : 'text-muted-foreground';

const IMPACT_COLORS = { high: 'bg-red-100 text-red-800', medium: 'bg-yellow-100 text-yellow-800', low: 'bg-green-100 text-green-800' };

const formatValue = (value: number, unit: string) => (unit === '%' ? `${value.toFixed(1)}%` : `${value.toFixed(2)} ${unit}`.trim());

function MetricCard({ metric, enabled }: { metric: SegmentMetric; enabled: Record<VarianceLevel, boolean> }) {
  const [showAll, setShowAll] = useState(false);
  const segments = showAll ? metric.segments : metric.segments.slice(0, 2);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg flex items-center justify-between">
          {metric.name}
          <Badge
            variant="outline"
            className={`text-xs ${metric.varianceScore > 70 ? 'border-red-200 text-red-700' :
              metric.varianceScore > 50 ? 'border-yellow-200 text-yellow-700' :
              'border-green-200 text-green-700'}`}
          >
            σ: {metric.varianceScore.toFixed(0)}%
          </Badge>
        </CardTitle>
        <div className="text-2xl font-bold">{formatValue(metric.overallValue, metric.unit)}</div>
      </CardHeader>
      <CardContent className="space-y-3">
        {segments.map((segment) => {
          const level = varianceLevel(segment.variance);
          if (!enabled[level]) return null;
          return (
            <div key={segment.id} className={`flex items-center justify-between p-3 rounded-lg border-2 ${LEVELS.find((l) => l.level === level)!.box}`}>
              <div className="flex items-center gap-2">
                {segment.id === 'mobile' && <Smartphone className="h-4 w-4 text-primary" />}
                {segment.id === 'desktop' && <Monitor className="h-4 w-4 text-primary" />}
                {segment.id === 'new' && <Users className="h-4 w-4 text-primary" />}
                {segment.id === 'returning' && <Target className="h-4 w-4 text-primary" />}
                <span className="text-sm font-medium">{segment.name}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-base">{formatValue(segment.value, metric.unit)}</span>
                <span className={`text-sm px-2 py-1 rounded ${getVarianceColor(segment.variance)}`}>({signedPercent(segment.variance)})</span>
              </div>
            </div>
          );
        })}

        {metric.segments.length > 2 && (
          <Button variant="ghost" size="sm" className="w-full" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : `Show all ${metric.segments.length} segments`} <ChevronRight className="h-3 w-3 ml-1" />
          </Button>
        )}

        <div className="pt-3 border-t text-sm text-muted-foreground bg-muted/30 p-2 rounded">
          <span className="font-medium">Largest gap to the overall value:</span> {Math.round(metric.maxVariance)}%
        </div>
      </CardContent>
    </Card>
  );
}

export function SegmentsTab({ selectedSite }: SegmentsTabProps) {
  const [activeView, setActiveView] = useState('overview');
  const [performanceCategory, setPerformanceCategory] = useState<GASegmentKey | null>(null);
  const [enabled, setEnabled] = useState<Record<VarianceLevel, boolean>>({ high: true, medium: true, low: true });
  const { filters } = useDashboardFilters();
  const range = { from: filters.from, to: filters.to };

  // Both sources follow the global date range.
  const internal = useSegmentAnalytics(selectedSite.id, range);
  const ga = useGASegmentAnalytics(selectedSite.id, range);

  // GA4 when it answered, otherwise CortIQ's own sessions.
  const segmentMetrics: SegmentMetric[] = ga.fromGA
    ? ga.segmentMetrics.filter((m) => m.segments.length > 0).map((m) => conversionRateMetric(`${m.name}: conversion rate`, m.segments))
    : internal.segmentMetrics;
  const isLoading = ga.isLoading || internal.isLoading;
  const error = ga.error ?? internal.error;
  const levelCounts = countVarianceLevels(segmentMetrics);
  const category = CATEGORIES.find((c) => c.key === performanceCategory);
  const categorySegments = ga.segmentMetrics.find((m) => m.key === performanceCategory)?.segments ?? [];

  return (
    <div className="space-y-6 animate-fade-in">
      {error && <LoadError error={error} onRetry={() => { ga.refetch(); internal.refetch(); }} what="segments" />}
      {ga.gaError && (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>GA4 could not be read, so CortIQ's own sessions are shown. {ga.gaError}</AlertDescription>
        </Alert>
      )}

      {/* Segment Health Overview */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PieChart className="h-5 w-5" />
            Segment Health Overview
          </CardTitle>
          <CardDescription>
            Segments by how far they are from the overall value: high over 30%, medium over 15%
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-6">
            {LEVELS.map(({ level, label, dot }) => (
              <div key={level} className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <div className={`w-3 h-3 rounded-full ${dot}`}></div>
                  <span className="text-sm font-medium">{label} ({isLoading || error ? '…' : levelCounts[level]})</span>
                </div>
                <Switch
                  aria-label={`Show ${label.toLowerCase()} segments`}
                  checked={enabled[level]}
                  onCheckedChange={(checked) => setEnabled((prev) => ({ ...prev, [level]: checked }))}
                />
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Navigation */}
      <Tabs value={activeView} onValueChange={setActiveView}>
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="performance">Performance</TabsTrigger>
          <TabsTrigger value="revenue">Revenue</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-6">
          {isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {[1, 2, 3].map((i) => <div key={i} className="h-48 animate-pulse rounded-lg bg-muted" />)}
            </div>
          ) : error ? null : segmentMetrics.length === 0 ? (
            <Card>
              <CardContent className="pt-6">
                <NotMeasured
                  label="No sessions in this period"
                  hint="Segments need sessions from the tracking script (after analytics consent) or GA4."
                  tab="setup"
                  action="Check the setup"
                />
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {segmentMetrics.map((metric) => <MetricCard key={metric.name} metric={metric} enabled={enabled} />)}
              </div>

              {internal.insights.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <AlertTriangle className="h-5 w-5 text-orange-500" />
                      Insights for the selected period
                    </CardTitle>
                    <CardDescription>From CortIQ's own sessions</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {internal.insights.map((insight) => (
                      <div key={insight.id} className="p-4 border rounded-lg">
                        <div className="flex items-center gap-2 mb-1">
                          <h4 className="font-medium">{insight.title}</h4>
                          <Badge className={IMPACT_COLORS[insight.impact]}>{insight.impact}</Badge>
                        </div>
                        <p className="text-sm text-muted-foreground mb-2">{insight.description}</p>
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-blue-600 font-medium">{insight.metric}</span>
                          <span>•</span>
                          <span className="text-green-700">Action: {insight.action}</span>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </TabsContent>

        <TabsContent value="performance" className="space-y-6">
          {!category ? (
            <Card>
              <CardHeader>
                <CardTitle>Performance Segments</CardTitle>
                <CardDescription>
                  Analyze traffic sources, user behavior, devices, and geography
                </CardDescription>
                {ga.fromGA && <VendorDaysNote source="ga4" />}
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  {CATEGORIES.map(({ key, label, icon: Icon }) => (
                    <Button
                      key={key}
                      variant="outline"
                      className="h-20 flex flex-col items-center justify-center"
                      onClick={() => setPerformanceCategory(key)}
                    >
                      <Icon className="h-5 w-5 mb-2" />
                      {label}
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              <Button variant="outline" onClick={() => setPerformanceCategory(null)} className="mb-4">
                ← Back to categories
              </Button>
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <category.icon className="h-5 w-5" />
                    {category.title}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : categorySegments.length > 0 ? (
                    <div className="space-y-4">
                      {categorySegments.slice(0, 10).map((segment) => (
                        <div key={segment.id} className="flex items-center justify-between p-4 border rounded-lg">
                          <div>
                            <h3 className="font-medium">{segment.name}</h3>
                            <p className="text-sm text-muted-foreground">
                              {segment.sessions} sessions ({segment.percentage.toFixed(1)}%)
                            </p>
                          </div>
                          <div className="text-right">
                            {segment.users !== null && <div className="font-bold">{segment.users} users</div>}
                            <div className="text-sm text-muted-foreground">{category.detail(segment)}</div>
                          </div>
                        </div>
                      ))}
                      {categorySegments.length > 10 && (
                        <p className="text-xs text-muted-foreground">Top 10 of {categorySegments.length}</p>
                      )}
                    </div>
                  ) : ga.fromGA ? (
                    <p className="text-sm text-muted-foreground">GA4 returned no rows for this period.</p>
                  ) : (
                    <NotMeasured hint="These segments come from Google Analytics 4. Connect a GA4 property to see them." tab="integrations" action="Open integrations" />
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>

        <TabsContent value="revenue" className="space-y-6">
          {internal.revenueMetric ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <MetricCard metric={internal.revenueMetric} enabled={{ high: true, medium: true, low: true }} />
              <p className="text-sm text-muted-foreground">
                Conversion values recorded by CortIQ after consent, per session. The values carry no currency: if your goals
                use more than one, the sum mixes them.
              </p>
            </div>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <BarChart3 className="h-5 w-5" />
                  Revenue Segments
                </CardTitle>
              </CardHeader>
              <CardContent>
                {!isLoading && !error && (
                  <NotMeasured
                    hint="No conversion with a value in this period. Give your conversion goals a value to compare segments."
                    tab="conversion-goals"
                    action="Open goals"
                  />
                )}
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
