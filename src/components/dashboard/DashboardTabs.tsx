import React, { lazy, Suspense } from 'react';
import { TabErrorBoundary } from './TabErrorBoundary';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { OverviewTab } from './tabs/OverviewTab';
import { FilterScopeNotice, type FilterScopeNotes } from './FilterScopeNotice';
import { HIDDEN_TABS } from './nav/navSections';
import { PixelReadinessCard } from './PixelReadinessCard';
import { PipelineAlerts } from './overview/PipelineAlerts';
import { HealthSummary, SignalTable } from './health/MeasurementHealth';
import { CoverageDays } from './health/CoverageDays';
import { ShadowIncidents } from './health/ShadowIncidents';
import { WeeklyReportCard } from './health/WeeklyReportCard';
import type { Site } from '@/types/dashboard';
import type { SitePatch } from '@/hooks/useSites';
import { useAnalytics } from '@/hooks/useAnalytics';
import { useFilterParams } from '@/hooks/useFilterParams';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';

const SiteQualityTab           = lazy(() => import('./tabs/SiteQualityTab').then(m => ({ default: m.SiteQualityTab })));
const HeatmapTab               = lazy(() => import('./tabs/HeatmapTab').then(m => ({ default: m.HeatmapTab })));
const AnalyticsTab             = lazy(() => import('./tabs/AnalyticsTab').then(m => ({ default: m.AnalyticsTab })));
const AdsTab                   = lazy(() => import('./tabs/AdsTab').then(m => ({ default: m.AdsTab })));
const FormAnalyticsTab         = lazy(() => import('./tabs/FormAnalyticsTab').then(m => ({ default: m.FormAnalyticsTab })));
const AITab                    = lazy(() => import('./tabs/AITab').then(m => ({ default: m.AITab })));
const AIBotTab                 = lazy(() => import('./tabs/AIBotTab').then(m => ({ default: m.AIBotTab })));
const KPITab                   = lazy(() => import('./tabs/KPITab').then(m => ({ default: m.KPITab })));
const SegmentsTab              = lazy(() => import('./tabs/SegmentsTab').then(m => ({ default: m.SegmentsTab })));
const SetupTab                 = lazy(() => import('./tabs/SetupTab').then(m => ({ default: m.SetupTab })));
const MarketsTab               = lazy(() => import('./tabs/MarketsTab').then(m => ({ default: m.MarketsTab })));
const ExternalIntegrationsTab  = lazy(() => import('./tabs/ExternalIntegrationsTab').then(m => ({ default: m.ExternalIntegrationsTab })));
const CookiefreeAnalyticsTab   = lazy(() => import('./tabs/CookiefreeAnalyticsTab').then(m => ({ default: m.CookiefreeAnalyticsTab })));
const ApiKeysTab               = lazy(() => import('./tabs/ApiKeysTab').then(m => ({ default: m.ApiKeysTab })));
const ApiKeyManager            = lazy(() => import('./ApiKeyManager'));
const MCPServerConfig          = lazy(() => import('./MCPServerConfig').then(m => ({ default: m.MCPServerConfig })));
const GDPRTab                  = lazy(() => import('./tabs/GDPRTab').then(m => ({ default: m.GDPRTab })));
const ConsentTab               = lazy(() => import('./tabs/ConsentTab').then(m => ({ default: m.ConsentTab })));
const NavigationTab            = lazy(() => import('./tabs/NavigationTab').then(m => ({ default: m.NavigationTab })));
const BehavioralAlertsTab      = lazy(() => import('./tabs/BehavioralAlertsTab').then(m => ({ default: m.BehavioralAlertsTab })));
const UserLTVTab               = lazy(() => import('./tabs/UserLTVTab').then(m => ({ default: m.UserLTVTab })));
const ClickFraudTab            = lazy(() => import('./tabs/ClickFraudTab').then(m => ({ default: m.ClickFraudTab })));
const TagManager               = lazy(() => import('./TagManager').then(m => ({ default: m.TagManager })));
const GeolocationDashboard     = lazy(() => import('./GeolocationDashboard').then(m => ({ default: m.GeolocationDashboard })));
const IPSegmentsTab                = lazy(() => import('./tabs/IPSegmentsTab').then(m => ({ default: m.IPSegmentsTab })));
const AgentOpsTab                  = lazy(() => import('./tabs/AgentOpsTab').then(m => ({ default: m.AgentOpsTab })));
const ZeroClickRiskIndex           = lazy(() => import('./ZeroClickRiskIndex').then(m => ({ default: m.ZeroClickRiskIndex })));
const HighImpressionLowCTR        = lazy(() => import('./HighImpressionLowCTR').then(m => ({ default: m.HighImpressionLowCTR })));
const GSCVisibilitySection         = lazy(() => import('./GSCVisibilitySection').then(m => ({ default: m.GSCVisibilitySection })));
const AIVisibilityTab              = lazy(() => import('./tabs/AIVisibilityTab').then(m => ({ default: m.AIVisibilityTab })));
const NotificationChannelsConfig   = lazy(() => import('./NotificationChannelsConfig').then(m => ({ default: m.NotificationChannelsConfig })));
const WebhookManager               = lazy(() => import('./WebhookManager').then(m => ({ default: m.WebhookManager })));
const SocialMediaTab               = lazy(() => import('./tabs/SocialMediaTab').then(m => ({ default: m.SocialMediaTab })));
const UTMSegmentsTab               = lazy(() => import('./tabs/UTMSegmentsTab').then(m => ({ default: m.UTMSegmentsTab })));
const AgentMacroManager            = lazy(() => import('./AgentMacroManager').then(m => ({ default: m.AgentMacroManager })));
const AgentRegistry                = lazy(() => import('./AgentRegistry').then(m => ({ default: m.AgentRegistry })));
const EcommerceTab                 = lazy(() => import('./tabs/EcommerceTab').then(m => ({ default: m.EcommerceTab })));
const CampaignDashboard            = lazy(() => import('./CampaignDashboard').then(m => ({ default: m.CampaignDashboard })));
const ContentPerformance           = lazy(() => import('./ContentPerformance').then(m => ({ default: m.ContentPerformance })));
const ContentTrackingAdvanced      = lazy(() => import('./ContentTrackingAdvanced').then(m => ({ default: m.ContentTrackingAdvanced })));
const ConversionGoalsConfig        = lazy(() => import('./ConversionGoalsConfig').then(m => ({ default: m.ConversionGoalsConfig })));
const FunnelsTab                   = lazy(() => import('./tabs/FunnelsTab').then(m => ({ default: m.FunnelsTab })));
const AttributionTab               = lazy(() => import('./tabs/AttributionTab').then(m => ({ default: m.AttributionTab })));
const ReportBuilder                = lazy(() => import('./ReportBuilder').then(m => ({ default: m.ReportBuilder })));
const CustomDimensions             = lazy(() => import('./CustomDimensions').then(m => ({ default: m.CustomDimensions })));
const ServerLogAnalytics           = lazy(() => import('./ServerLogAnalytics').then(m => ({ default: m.ServerLogAnalytics })));
const RealTimeWidget               = lazy(() => import('./RealTimeWidget').then(m => ({ default: m.RealTimeWidget })));

// Tabs that receive the global date range (directly or as derived start/end dates).
const DATE_AWARE = new Set([
  'analytics', 'geolocation', 'campaigns', 'content-performance', 'content-tracking', 'navigation',
  'click-fraud', 'cookiefree', 'heatmap', 'forms', 'agent-ops', 'ip-segments',
  'server-logs', 'ai-bots', 'ai', 'ai-visibility', 'zero-click-risk', 'segments',
  'ecommerce', 'social-media', 'kpi', 'paid-ads', 'attribution', 'google-search', 'user-ltv', 'funnels',
]);

// Tabs whose RPCs also apply the URL and segment filters (public.session_matches_filters).
const FILTER_AWARE = new Set([
  'analytics', 'geolocation', 'campaigns', 'navigation', 'social-media', 'content-performance', 'attribution',
  'forms',
]);

// Tabs whose RPCs apply the URL filter but where a segment has no meaning: their rows are
// not linked to a visit with UTM data (heatmap points, AI bot hits).
const PATH_AWARE = new Set(['heatmap', 'ai-bots']);

// What the notice says about parts of a tab the filters do not reach.
const FILTER_NOTES: Record<string, FilterScopeNotes> = {
  heatmap: { segment: 'Heatmap clicks and scrolls are not linked to a visit.' },
  'ai-bots': {
    segment: 'AI bot hits carry no UTM or visitor data.',
    partial: 'Agent journeys and the security analysis use the date range only.',
  },
  analytics: { partial: 'The page funnel lists pages under the URL filter but does not apply the segment: heatmap clicks are not linked to a visit.' },
  forms: { partial: 'The field funnel, form discovery and the form list cover all recorded data without filters.' },
  'click-fraud': {
    path: 'Click fraud scores every paid visit against the Google Ads clicks for the period; a subset would read as missing visits.',
    segment: 'Click fraud scores every paid visit against the Google Ads clicks for the period; a subset would read as missing visits.',
  },
  'content-performance': { partial: 'Tagged blocks use the date range only; scroll depth is hidden while a segment is selected.' },
  'google-search': { date: 'Search Console data is stored per month, so the date range is rounded out to whole months.' },
  attribution: { partial: 'Pixel readiness always covers the last 30 days without filters. AI influence uses the date range only.' },
  funnels: { partial: 'Funnels use the date range only: a funnel follows whole visits, so URL and segment filters would cut visits in two.' },
};

// Tabs where the global filters have no meaning (settings, live view, latest alerts):
// no "does not apply the filter" notice.
const NO_FILTER_NOTICE = new Set([
  'overview', 'realtime', 'alerts',
  'setup', 'site-quality', 'consent', 'markets', 'integrations', 'cortiq-api', 'api-keys', 'gdpr', 'notifications', 'tag-manager',
  'utm-segments', 'agent-macros', 'agent-registry', 'conversion-goals', 'report-builder',
]);

// Tabs that render their own notice because what the filters reach depends on the data
// source (GA4 or CortIQ) picked inside the tab.
const SELF_NOTICE = new Set(['kpi', 'paid-ads']);

interface DashboardTabsProps {
  selectedSite: Site;
  dateRange?: import('react-day-picker').DateRange;
  onSiteDeleted?: () => void;
  onSiteUpdated?: (patch: SitePatch) => void;
  activeTab: string;
  onTabChange: (value: string) => void;
}

function DashboardTabsInner({ selectedSite, onSiteDeleted, onSiteUpdated, activeTab, onTabChange }: DashboardTabsProps) {
  // Active tab lives in the URL (?tab=); Dashboard.tsx owns it so the sidebar
  // (DashboardSidebar) and this content switch share one value.
  const setActiveTab = onTabChange;
  const filterParams = useFilterParams();
  const { filters, bounds } = useDashboardFilters();
  const { analytics, error: analyticsError, refetch: refetchAnalytics } = useAnalytics(selectedSite.id, bounds, filterParams);

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6 w-full">
      {!NO_FILTER_NOTICE.has(activeTab) && !SELF_NOTICE.has(activeTab) && !HIDDEN_TABS[activeTab] && <FilterScopeNotice
        supports={{
          date: DATE_AWARE.has(activeTab),
          path: FILTER_AWARE.has(activeTab) || PATH_AWARE.has(activeTab),
          segment: FILTER_AWARE.has(activeTab),
        }}
        notes={FILTER_NOTES[activeTab]}
      />}
      {HIDDEN_TABS[activeTab] && (
        <div role="note" className="rounded-md border bg-muted/40 px-4 py-6 text-sm text-muted-foreground">
          {HIDDEN_TABS[activeTab]}
        </div>
      )}
      <TabsContent value="overview" className="space-y-6">
        <TabErrorBoundary tabName="Overview">
          <OverviewTab selectedSite={selectedSite} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <Suspense fallback={<div className="py-12 text-center text-sm text-muted-foreground">Loading...</div>}>

      <TabsContent value="heatmap" className="space-y-6">
        <TabErrorBoundary tabName="Heatmap">
          <HeatmapTab siteId={selectedSite.id} selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="forms" className="space-y-6">
        <TabErrorBoundary tabName="Forms">
          <FormAnalyticsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="ai" className="space-y-6">
        <TabErrorBoundary tabName="AI Traffic">
          <AITab selectedSite={selectedSite} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="ai-bots" className="space-y-6">
        <TabErrorBoundary tabName="AI Agents">
          <AIBotTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="agent-ops" className="space-y-6">
        <TabErrorBoundary tabName="Agent Ops">
          <AgentOpsTab companyId={selectedSite.user_id ?? null} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="google-search" className="space-y-6">
        <TabErrorBoundary tabName="Google Search">
          <GSCVisibilitySection
            siteId={selectedSite.id}
            startDate={filters.from}
            endDate={filters.to}
            onNavigateToIntegrations={() => setActiveTab('integrations')} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="zero-click-risk" className="space-y-6">
        <TabErrorBoundary tabName="AI crawl exposure">
          <ZeroClickRiskIndex siteId={selectedSite.id} />
        </TabErrorBoundary>
        <TabErrorBoundary tabName="High Impression Low CTR">
          <HighImpressionLowCTR siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="ai-visibility" className="space-y-6">
        <TabErrorBoundary tabName="AI Visibility">
          <AIVisibilityTab siteId={selectedSite.id} siteDomain={selectedSite.domain} onNavigateToIntegrations={() => setActiveTab('integrations')} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="kpi" className="space-y-6">
        <TabErrorBoundary tabName="KPI Dashboard">
          <KPITab selectedSite={selectedSite} onNavigate={setActiveTab} onNavigateToIntegrations={() => setActiveTab('integrations')} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="segments" className="space-y-6">
        <TabErrorBoundary tabName="Segments">
          <SegmentsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="navigation" className="space-y-6">
        <TabErrorBoundary tabName="Navigation">
          <NavigationTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="alerts" className="space-y-6">
        <TabErrorBoundary tabName="Alerts">
          <HealthSummary siteId={selectedSite.id} onNavigate={setActiveTab} />
          <PipelineAlerts siteId={selectedSite.id} showAllClear />
          <CoverageDays siteId={selectedSite.id} />
          <ShadowIncidents siteId={selectedSite.id} />
          <SignalTable siteId={selectedSite.id} />
          <WeeklyReportCard siteId={selectedSite.id} />
          <BehavioralAlertsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="analytics" className="space-y-6">
        <TabErrorBoundary tabName="Analytics">
          <AnalyticsTab selectedSite={selectedSite} analytics={analytics} analyticsError={analyticsError} onRetryAnalytics={refetchAnalytics} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="paid-ads" className="space-y-6">
        <TabErrorBoundary tabName="Ads">
          <AdsTab selectedSite={selectedSite.id} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="attribution" className="space-y-6">
        <TabErrorBoundary tabName="Attribution Gap">
          <AttributionTab selectedSite={selectedSite} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="cookiefree" className="space-y-6">
        <TabErrorBoundary tabName="Cookie-Free">
          <CookiefreeAnalyticsTab selectedSite={selectedSite} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="integrations" className="space-y-6">
        <TabErrorBoundary tabName="Integrations">
          <ExternalIntegrationsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="cortiq-api" className="space-y-6">
        <TabErrorBoundary tabName="CortIQ API & MCP">
          <ApiKeyManager />
          <MCPServerConfig />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="api-keys" className="space-y-6">
        <TabErrorBoundary tabName="API Keys">
          <ApiKeysTab />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="gdpr" className="space-y-6">
        <TabErrorBoundary tabName="GDPR">
          <GDPRTab selectedSite={selectedSite} onSiteUpdated={onSiteUpdated} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="consent" className="space-y-6">
        <TabErrorBoundary tabName="Consent & cookie banner">
          <ConsentTab key={selectedSite.id} selectedSite={selectedSite} onSiteUpdated={onSiteUpdated} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="setup" className="space-y-6">
        <TabErrorBoundary tabName="Setup">
          <SetupTab selectedSite={selectedSite} onSiteDeleted={onSiteDeleted} onSiteUpdated={onSiteUpdated} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="site-quality" className="space-y-6">
        <TabErrorBoundary tabName="Site quality">
          <SiteQualityTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="markets" className="space-y-6">
        <TabErrorBoundary tabName="Markets & legal rules">
          <MarketsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      {/* Advanced Features Tabs */}
      <TabsContent value="tag-manager" className="space-y-6">
        <TabErrorBoundary tabName="Tag Manager">
          <TagManager siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="geolocation" className="space-y-6">
        <TabErrorBoundary tabName="Geolocation">
          <GeolocationDashboard siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="user-ltv" className="space-y-6">
        <TabErrorBoundary tabName="Customer value">
          <UserLTVTab selectedSiteId={selectedSite.id} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="click-fraud" className="space-y-6">
        <TabErrorBoundary tabName="Click Fraud">
          <ClickFraudTab
            selectedSite={selectedSite.id}
            onNavigate={setActiveTab}
            startDate={filters.from}
            endDate={filters.to}
          />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="notifications" className="space-y-6">
        <TabErrorBoundary tabName="Notifications">
          <NotificationChannelsConfig selectedSite={selectedSite} />
          <WebhookManager selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="ip-segments" className="space-y-6">
        <TabErrorBoundary tabName="Network Segments">
          <IPSegmentsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="social-media" className="space-y-6">
        <TabErrorBoundary tabName="Social Media">
          <SocialMediaTab selectedSite={selectedSite} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="utm-segments" className="space-y-6">
        <TabErrorBoundary tabName="UTM Segments">
          <UTMSegmentsTab selectedSite={selectedSite} />
        </TabErrorBoundary>
      </TabsContent>

      {/* AI — Agent Macros & Registry */}
      <TabsContent value="agent-macros" className="space-y-6">
        <TabErrorBoundary tabName="Agent Macros">
          <AgentMacroManager siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="agent-registry" className="space-y-6">
        <TabErrorBoundary tabName="Agent Registry">
          <AgentRegistry siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      {/* Commerce */}
      <TabsContent value="ecommerce" className="space-y-6">
        <TabErrorBoundary tabName="E-commerce">
          <EcommerceTab selectedSiteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="campaigns" className="space-y-6">
        <TabErrorBoundary tabName="Campaigns">
          <CampaignDashboard siteId={selectedSite.id} domain={selectedSite.domain} onNavigate={setActiveTab} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="content-performance" className="space-y-6">
        <TabErrorBoundary tabName="Content Performance">
          <ContentPerformance siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="content-tracking" className="space-y-6">
        <TabErrorBoundary tabName="Content Tracking">
          <ContentTrackingAdvanced siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="conversion-goals" className="space-y-6">
        <TabErrorBoundary tabName="Conversion Goals">
          <div className="space-y-6">
            <PixelReadinessCard selectedSite={selectedSite} />
            <ConversionGoalsConfig selectedSite={selectedSite} />
          </div>
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="funnels" className="space-y-6">
        <TabErrorBoundary tabName="Funnels">
          <FunnelsTab siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      {/* More / Settings */}
      <TabsContent value="report-builder" className="space-y-6">
        <TabErrorBoundary tabName="Report Builder">
          <CustomDimensions siteId={selectedSite.id} />
          <ReportBuilder siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="server-logs" className="space-y-6">
        <TabErrorBoundary tabName="Server Logs">
          <ServerLogAnalytics siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      <TabsContent value="realtime" className="space-y-6">
        <TabErrorBoundary tabName="Real-Time">
          <RealTimeWidget siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>

      </Suspense>
    </Tabs>
  );
}

// UTMSegmentProvider now wraps the whole dashboard (Dashboard.tsx) so the filter panel shares it.
export function DashboardTabs(props: DashboardTabsProps) {
  return <DashboardTabsInner {...props} />;
}
