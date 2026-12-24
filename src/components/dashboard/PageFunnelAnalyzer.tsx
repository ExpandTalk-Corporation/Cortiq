// src/components/dashboard/PageFunnelAnalyzer.tsx
// Funnel for one page: visits → form interaction → submission, plus phone/email clicks.
// Follows the global date range. The URL filter limits which pages can be picked; the segment
// filter does not apply because heatmap clicks are not linked to a visit (see FILTER_NOTES).
import React, { useState, useEffect, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { PageSelector } from '@/components/dashboard/PageSelector';
import { 
  Users, 
  MousePointer, 
  Send, 
  TrendingDown, 
  TrendingUp, 
  Eye,
  FormInput,
  Phone,
  ArrowRight,
  Filter
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toPageFunnel, type PageFunnel } from '@/lib/pageFunnel';
import { percent } from '@/lib/metrics';
import { LoadError } from '@/components/dashboard/LoadError';
import { NotMeasured } from '@/components/dashboard/NotMeasured';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';

interface PageFunnelAnalyzerProps {
  siteId: string;
}

// Pages that usually carry a conversion; listed first.
const IMPORTANT_PAGE_HINTS = [
  '/kontakt', '/contact', '/boka', '/offert', '/lediga-jobb', '/karriar', '/jobs', '/ansok',
  '/tjanster', '/services', '/produkter', '/products', '/priser', '/pricing',
];

const HOW_FORMS = 'Needs form tracking in the tracking script and visitors who accept analytics.';
const HOW_CONTACT = 'Needs click tracking on tel: and mailto: links, after analytics consent.';

export function PageFunnelAnalyzer({ siteId }: PageFunnelAnalyzerProps) {
  const { filters } = useDashboardFilters();
  const p_from = filters.from;
  const p_to = filters.to;
  const p_path = filters.path;
  const [selectedUrl, setSelectedUrl] = useState('');
  const [funnelData, setFunnelData] = useState<PageFunnel | null>(null);
  const [pagesError, setPagesError] = useState<unknown>(null);
  const [funnelError, setFunnelError] = useState<unknown>(null);
  const [availablePages, setAvailablePages] = useState<{ url: string; detail: string }[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // Only the latest funnel request may set state; switching page or range drops older answers.
  const loadId = useRef(0);
  const pagesId = useRef(0);

  useEffect(() => {
    if (siteId && p_from && p_to) {
      loadAvailablePages();
    }
  }, [siteId, p_from, p_to, p_path]);

  useEffect(() => {
    if (selectedUrl && siteId && p_from && p_to) {
      loadFunnelData();
    } else {
      loadId.current++;
      setFunnelData(null);
      setFunnelError(null);
      setIsLoading(false);
    }
  }, [selectedUrl, siteId, p_from, p_to]);

  const loadAvailablePages = async () => {
    const id = ++pagesId.current;
    setPagesError(null);
    try {
      // Most viewed pages in the date range under the URL filter (get_top_pages).
      const { data, error } = await supabase.rpc('get_top_pages', {
        p_site_id: siteId, p_from, p_to, p_limit: 200, p_path,
      });
      if (id !== pagesId.current) return;
      if (error) throw error;
      // jsonb RPC: the shape is defined by get_top_pages.
      const top = data as unknown as { pages?: { url: string; views: number }[] } | null;

      const sorted: { url: string; views: number }[] = (top?.pages ?? []).map((p: { url: string; views: number }) => ({
        url: p.url, views: Number(p.views ?? 0),
      }));
      const isImportant = (url: string) => IMPORTANT_PAGE_HINTS.some((hint) => url.includes(hint));
      // Important pages first, then the most viewed.
      const finalPages = [...sorted.filter((p) => isImportant(p.url)), ...sorted.filter((p) => !isImportant(p.url))]
        .slice(0, 25);

      setAvailablePages(finalPages.map((p) => ({ url: p.url, detail: `${p.views.toLocaleString('en-US')} views` })));

      // Keep the selection while it is still in the list; otherwise default to the first page.
      setSelectedUrl((current) =>
        current && finalPages.some((p) => p.url === current) ? current : finalPages[0]?.url ?? '');
    } catch (error) {
      console.error('Error loading available pages:', error);
      if (id !== pagesId.current) return;
      setAvailablePages([]);
      setPagesError(error);
    }
  };

  const loadFunnelData = async () => {
    if (!selectedUrl) return;
    const id = ++loadId.current;
    const stale = () => id !== loadId.current;

    // The previous page's numbers must not stay under the new choice.
    setFunnelData(null);
    setFunnelError(null);
    setIsLoading(true);
    try {
      // Counted in the database (get_page_funnel) for the global date range.
      const { data, error } = await supabase.rpc('get_page_funnel', {
        p_site_id: siteId, p_url: selectedUrl, p_from, p_to,
      });
      if (stale()) return;
      if (error) throw error;
      setFunnelData(toPageFunnel(data));
    } catch (error) {
      if (stale()) return;
      console.error('Error loading funnel data:', error);
      setFunnelError(error);
    } finally {
      if (!stale()) setIsLoading(false);
    }
  };

  const FunnelStep = ({ 
    icon: Icon, 
    title, 
    value, 
    total, 
    color = "blue",
    description,
    howToMeasure,
  }: {
    icon: any;
    title: string;
    value: number | null;
    total: number;
    color?: string;
    description: string;
    howToMeasure?: string;
  }) => {
    const percentage = percent(value, total);

    return (
      <div className="flex items-center justify-between p-4 border rounded-lg">
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-lg bg-${color}-100`}>
            <Icon className={`h-5 w-5 text-${color}-600`} />
          </div>
          <div>
            <div className="font-medium">{title}</div>
            <div className="text-sm text-muted-foreground">{description}</div>
          </div>
        </div>
        <div className="text-right">
          {value === null ? <NotMeasured hint={howToMeasure ?? ''} tab="setup" action="Open setup" className="max-w-56" /> : (
            <>
              <div className="text-2xl font-bold">{value}</div>
              {percentage !== null && <div className="text-sm text-muted-foreground">{percentage.toFixed(1)}% of page visits</div>}
            </>
          )}
        </div>
      </div>
    );
  };

  const highDropoff = (funnelData?.dropoffRate ?? 0) > 50;
  const phonePreferred = funnelData != null && funnelData.phoneClicks !== null && funnelData.formSubmissions !== null
    && funnelData.phoneClicks > funnelData.formSubmissions;

  return (
    <div className="space-y-6">
      {/* Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Filter className="h-5 w-5 text-purple-500" />
            Conversion Funnel Analysis
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Analyze the full conversion flow for a specific page · {p_from} – {p_to}
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="page-url">Select page to analyze</Label>
            <div className="space-y-2">
              <PageSelector
                siteId={siteId}
                selectedPage={selectedUrl}
                onPageChange={setSelectedUrl}
                pages={availablePages}
                placeholder="Select a page to analyze..."
              />
              <div className="text-xs text-muted-foreground">
                Pages viewed in the selected date range{p_path ? ` under ${p_path}` : ''}. Contact, jobs and service pages are listed first.
              </div>
            </div>
          </div>

          {selectedUrl && (
            <div className="p-3 bg-muted rounded-lg">
              <div className="text-sm">
                <strong>Analyzing:</strong> {selectedUrl}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {pagesError && <LoadError error={pagesError} onRetry={loadAvailablePages} what="pages" />}
      {funnelError && <LoadError error={funnelError} onRetry={loadFunnelData} what="page funnel" />}

      {/* Funnel Data */}
      {funnelData && (
        <>
          {/* Overview */}
          <div className="grid gap-4 md:grid-cols-4">
            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2">
                  <Eye className="h-5 w-5 text-blue-500" />
                  <div>
                    <div className="text-2xl font-bold">{funnelData.pageVisits}</div>
                    <div className="text-sm text-muted-foreground">Page visits</div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2">
                  <MousePointer className="h-5 w-5 text-green-500" />
                  <div>
                    <div className="text-2xl font-bold">{funnelData.totalClicks ?? <span className="text-base text-muted-foreground">Not measured</span>}</div>
                    <div className="text-sm text-muted-foreground">Total clicks</div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2">
                  <Send className="h-5 w-5 text-purple-500" />
                  <div>
                    <div className="text-2xl font-bold">{funnelData.formSubmissions ?? <span className="text-base text-muted-foreground">Not measured</span>}</div>
                    <div className="text-sm text-muted-foreground">Forms submitted</div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-5 w-5 text-orange-500" />
                  <div>
                    <div className="text-2xl font-bold">
                      {funnelData.conversionRate === null
                        ? <span className="text-base text-muted-foreground">Not measured</span>
                        : `${funnelData.conversionRate.toFixed(1)}%`}
                    </div>
                    <div className="text-sm text-muted-foreground">Forms submitted per visit</div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Detailed funnel */}
          <Card>
            <CardHeader>
              <CardTitle>Conversion Funnel</CardTitle>
              <p className="text-sm text-muted-foreground">
                Flow from page visit to conversion
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <FunnelStep
                icon={Eye}
                title="1. Page visits"
                value={funnelData.pageVisits}
                total={funnelData.pageVisits}
                color="blue"
                description="Visits to this page"
              />

              <div className="flex justify-center">
                <ArrowRight className="h-6 w-6 text-muted-foreground" />
              </div>

              <FunnelStep
                icon={FormInput}
                title="2. Form interaction"
                value={funnelData.formStarts}
                total={funnelData.pageVisits}
                color="green"
                description="Started filling in form or clicked a field"
                howToMeasure={HOW_FORMS}
              />

              <div className="flex justify-center">
                <ArrowRight className="h-6 w-6 text-muted-foreground" />
              </div>

              <FunnelStep
                icon={Send}
                title="3. Form submitted"
                value={funnelData.formSubmissions}
                total={funnelData.pageVisits}
                color="purple"
                description="Completed and submitted the form"
                howToMeasure={HOW_FORMS}
              />

              {/* Alternative conversions */}
              <div className="border-t pt-4 mt-6">
                <h4 className="font-medium mb-3">Alternative conversions</h4>
                <div className="grid gap-3 md:grid-cols-2">
                  <FunnelStep
                    icon={Phone}
                    title="Phone click"
                    value={funnelData.phoneClicks}
                    total={funnelData.pageVisits}
                    color="orange"
                    description="Clicked on phone number"
                    howToMeasure={HOW_CONTACT}
                  />

                  <FunnelStep
                    icon={Users}
                    title="Email click"
                    value={funnelData.emailClicks}
                    total={funnelData.pageVisits}
                    color="indigo"
                    description="Clicked on email address"
                    howToMeasure={HOW_CONTACT}
                  />
                </div>
              </div>

              {/* Insights: only from measured figures. */}
              {(highDropoff || phonePreferred) && (
                <div className="border-t pt-4 mt-6">
                  <h4 className="font-medium mb-3">Insights</h4>
                  <div className="space-y-2">
                    {highDropoff && (
                      <div className="flex items-center gap-2 p-3 bg-red-50 rounded-lg">
                        <TrendingDown className="h-5 w-5 text-red-500" />
                        <div className="text-sm">
                          <strong>High drop-off rate:</strong> {funnelData.dropoffRate!.toFixed(1)}% abandon the form.
                          Consider simplifying the form.
                        </div>
                      </div>
                    )}

                    {phonePreferred && (
                      <div className="flex items-center gap-2 p-3 bg-blue-50 rounded-lg">
                        <Phone className="h-5 w-5 text-blue-500" />
                        <div className="text-sm">
                          <strong>Phone preferred:</strong> More users click the phone number than submit the form.
                          Consider making the phone number more prominent.
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {isLoading && (
        <Card>
          <CardContent className="p-8 text-center">
            <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full mx-auto mb-4"></div>
            <p>Analyzing conversion funnel...</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}