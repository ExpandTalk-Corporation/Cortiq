import React, { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ExternalLink, Flame, BarChart3, Zap, Monitor, Smartphone, Tablet, TrendingDown, Eye, Camera, RefreshCw, Upload } from 'lucide-react';
import { aggregateCells, foldShare, foldPercentOfPage, pageAspectPercent } from '@/lib/heatmapGeometry';
import { HEATMAP_POINT_LIMIT } from '@/hooks/useHeatmapData';
import { useScreenshots, screenshotKey, type SiteScreenshots, type ScreenshotVariant } from '@/hooks/useScreenshots';
import { supabase } from '@/integrations/supabase/client';

// Use the shared type from dashboard.ts
import type { HeatmapPoint } from '@/types/dashboard';

const SCREENSHOT_VARIANT_OPTIONS: { value: ScreenshotVariant; label: string }[] = [
  { value: 'clean', label: 'Page' },
  { value: 'banner', label: 'With cookie banner' },
  { value: 'logged_in', label: 'Logged in' },
];

interface HeatmapVisualizationProps {
  heatmapData: HeatmapPoint[];
  selectedUrl: string;
  loading?: boolean;
  filters?: {
    deviceType?: string;
    days?: number;
    interactionType?: string;
  };
  pageTitle?: string;
  siteId?: string;
  /** Period the points cover, as shown to the user. */
  periodLabel?: string;
}

export function HeatmapVisualization({ 
  heatmapData, 
  selectedUrl, 
  loading,
  filters,
  pageTitle,
  siteId,
  periodLabel
}: HeatmapVisualizationProps) {
  const [viewMode, setViewMode] = useState<'heatmap' | 'points'>('heatmap');
  const [screenshots, setScreenshots] = useState<SiteScreenshots>({});
  const [isUploading, setIsUploading] = useState(false);
  // Clicks are recorded after consent, so the heatmap belongs on the page without its banner.
  const [variant, setVariant] = useState<ScreenshotVariant>('clean');
  const { takeScreenshot, getScreenshots, getScreenshotForPage, loading: screenshotLoading } = useScreenshots();

  useEffect(() => {
    if (siteId) {
      loadScreenshots();
    }
  }, [siteId, selectedUrl, filters?.deviceType]); // Add selectedUrl and deviceType as dependencies

  const loadScreenshots = async () => {
    if (!siteId) return;
    const screenshotData = await getScreenshots(siteId);
    setScreenshots(screenshotData);
  };

  const handleTakeScreenshot = async () => {
    if (!selectedUrl || !siteId) {
      console.error('Missing selectedUrl or siteId:', { selectedUrl, siteId });
      return;
    }
    
    
    try {
      if (variant === 'logged_in') return; // upload only
      await takeScreenshot(selectedUrl, siteId, filters?.deviceType as any || 'desktop', variant);
      await loadScreenshots(); // Reload screenshots after taking new one
    } catch (error) {
      console.error('Failed to take screenshot:', error);
    }
  };

  const handleUploadScreenshot = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !selectedUrl || !siteId) return;

    // Validate file type
    if (!file.type.startsWith('image/')) {
      alert('Please select an image file');
      return;
    }

    setIsUploading(true);

    try {
      // Generate unique filename
      const fileExt = file.name.split('.').pop();
      const fileName = `${siteId}/${selectedUrl.replace(/[^a-zA-Z0-9]/g, '_')}_${filters?.deviceType || 'all'}_${variant}_${Date.now()}.${fileExt}`;
      
      // Upload to Supabase Storage
      const { data: uploadData, error: uploadError } = await supabase.storage
        .from('page-screenshots')
        .upload(fileName, file, {
          cacheControl: '3600',
          upsert: false
        });

      if (uploadError) throw uploadError;

      // Get public URL
      const { data: { publicUrl } } = supabase.storage
        .from('page-screenshots')
        .getPublicUrl(fileName);

      // Update screenshot_urls in database
      const deviceType = filters?.deviceType || 'all';
      const newScreenshotData = {
        ...screenshots,
        [selectedUrl]: {
          ...screenshots[selectedUrl],
          [screenshotKey(deviceType, variant)]: {
            url: publicUrl,
            filename: fileName,
            timestamp: new Date().toISOString(),
            viewport_width: deviceType === 'mobile' ? 375 : deviceType === 'tablet' ? 768 : 1920,
            viewport_height: deviceType === 'mobile' ? 667 : deviceType === 'tablet' ? 1024 : 1080,
            uploaded: true,
            variant
          }
        }
      };

      const { error: updateError } = await supabase
        .from('sites')
        .update({ screenshot_urls: newScreenshotData as any })
        .eq('id', siteId);

      if (updateError) throw updateError;

      // Update local state
      setScreenshots(newScreenshotData);
      
      // Success message
      alert('Screenshot uploaded!');
      
    } catch (error) {
      console.error('Error uploading screenshot:', error);
      alert('Error uploading screenshot');
    } finally {
      setIsUploading(false);
      // Clear file input
      event.target.value = '';
    }
  };

  const currentScreenshot = getScreenshotForPage(screenshots, selectedUrl, filters?.deviceType || 'desktop', variant);
  const deviceFilter = filters?.deviceType || 'all';
  // Which device the shown screenshot was taken for (lookup falls back to 'all', then 'desktop').
  const screenshotDevice = (() => {
    const urlShots = screenshots[selectedUrl] as Record<string, unknown> | undefined;
    if (!currentScreenshot || !urlShots) return null;
    const key = Object.keys(urlShots).find((k) => urlShots[k] === currentScreenshot);
    return key ? key.split(':')[0] : null;
  })();
  // Taken before banner hiding existed: it may still show the cookie banner.
  const legacyCleanShot = variant === 'clean' && Boolean(currentScreenshot)
    && !currentScreenshot?.variant && !currentScreenshot?.uploaded;
  const layoutMismatch = Boolean(currentScreenshot) && deviceFilter !== 'all' && screenshotDevice !== deviceFilter
    && !(deviceFilter === 'desktop' && screenshotDevice === 'all');

  const cells = useMemo(() => aggregateCells(heatmapData), [heatmapData]);
  const fold = useMemo(() => foldShare(heatmapData), [heatmapData]);
  const foldPercent = useMemo(() => foldPercentOfPage(heatmapData), [heatmapData]);
  const canvasAspect = useMemo(() => pageAspectPercent(heatmapData), [heatmapData]);

  const totalInteractions = fold.above + fold.below + fold.unknown;
  const maxCount = Math.max(...cells.map((c) => c.count), 1);
  const known = fold.above + fold.below;
  const aboveFoldPercentage = known > 0 ? Math.round((fold.above / known) * 100) : 0;
  const belowFoldPercentage = known > 0 ? 100 - aboveFoldPercentage : 0;
  const capped = heatmapData.length >= HEATMAP_POINT_LIMIT;

  const getHeatColor = (count: number) => {
    const ratio = count / maxCount;
    if (ratio > 0.8) return '220, 38, 38';
    if (ratio > 0.6) return '239, 68, 68';
    if (ratio > 0.4) return '249, 115, 22';
    if (ratio > 0.2) return '234, 179, 8';
    return '59, 130, 246';
  };

  const getIntensityColor = (count: number) => {
    const ratio = count / maxCount;
    if (ratio > 0.8) return 'bg-red-600';
    if (ratio > 0.6) return 'bg-red-500';
    if (ratio > 0.4) return 'bg-orange-500';
    if (ratio > 0.2) return 'bg-yellow-500';
    return 'bg-blue-500';
  };

  const getDeviceIcon = (deviceType: string) => {
    switch (deviceType?.toLowerCase()) {
      case 'mobile': return <Smartphone className="h-4 w-4" />;
      case 'tablet': return <Tablet className="h-4 w-4" />;
      default: return <Monitor className="h-4 w-4" />;
    }
  };

  const interactionLabel = filters?.interactionType === 'all' ? 'interactions' : `${filters?.interactionType || 'click'}s`;

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Flame className="h-5 w-5 text-orange-500" />
            Heatmap Visualization
          </CardTitle>
          <CardDescription>Loading heatmap data...</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center min-h-[400px]">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent"></div>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex-1 min-w-0">
            <CardTitle className="flex items-center gap-2 text-xl">
              <Flame className="h-6 w-6 text-red-500" />
              Heatmap Visualization
            </CardTitle>
            <div className="mt-2 space-y-1">
              {pageTitle && (
                <div className="text-lg font-semibold text-foreground">
                  {pageTitle}
                </div>
              )}
              <div className="text-sm text-muted-foreground font-mono bg-muted/50 px-2 py-1 rounded truncate">
                {selectedUrl}
              </div>
              <CardDescription>
                Showing {interactionLabel}
                {deviceFilter !== 'all' && (
                  <span className="inline-flex items-center gap-1 ml-2">
                    {getDeviceIcon(deviceFilter)}
                    {deviceFilter}
                  </span>
                )}
                {' '}on this page. Each spot is where visitors clicked, placed by its position on the whole
                page; warmer colours mean more clicks in the same spot. The dashed line marks a typical first
                screen, so anything below it was only reached by visitors who scrolled. Positions are laid over
                a screenshot of the page, so update the screenshot after a redesign. Data comes from the CortIQ
                tracking script and is recorded only after a visitor accepts analytics cookies, so clicks on
                the cookie banner itself are never in the heatmap.
              </CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Screenshot version">
              {SCREENSHOT_VARIANT_OPTIONS.map((o) => (
                <Button
                  key={o.value}
                  variant={variant === o.value ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-7 px-2 text-xs"
                  aria-pressed={variant === o.value}
                  onClick={() => setVariant(o.value)}
                >
                  {o.label}
                </Button>
              ))}
            </div>

            {variant !== 'logged_in' && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleTakeScreenshot}
                disabled={screenshotLoading || !siteId}
              >
                {screenshotLoading ? (
                  <RefreshCw className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <Camera className="h-4 w-4 mr-1" />
                )}
                {currentScreenshot ? 'Update screenshot' : 'Take screenshot'}
              </Button>
            )}

            <div className="flex flex-col gap-2">
              <div className="flex items-center">
                <label htmlFor="screenshot-upload" className="cursor-pointer">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!selectedUrl || isUploading || !siteId}
                    asChild
                  >
                    <span>
                      {isUploading ? (
                        <RefreshCw className="h-4 w-4 mr-1 animate-spin" />
                      ) : (
                        <Upload className="h-4 w-4 mr-1" />
                      )}
                      {isUploading ? 'Uploading...' : 'Upload screenshot'}
                    </span>
                  </Button>
                </label>
                <input
                  id="screenshot-upload"
                  type="file"
                  accept="image/*"
                  onChange={handleUploadScreenshot}
                  className="hidden"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Full-page screenshot, {deviceFilter === 'mobile' ? '375' : deviceFilter === 'tablet' ? '768' : '1920'}px wide
                {variant === 'logged_in' && ". Log in, then use the browser's full-size screenshot (DevTools → Capture full size screenshot)."}
              </p>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => window.open(selectedUrl, '_blank')}
            >
              <ExternalLink className="h-4 w-4 mr-1" />
              Open page
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {/* Statistics */}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
            <div className="flex items-center gap-2 p-3 bg-muted/50 rounded-lg">
              <Zap className="h-4 w-4 text-orange-500" />
              <div>
                <div className="text-sm font-medium">{totalInteractions.toLocaleString()}</div>
                <div className="text-xs text-muted-foreground">Clicks</div>
              </div>
            </div>
            <div className="flex items-center gap-2 p-3 bg-muted/50 rounded-lg">
              <BarChart3 className="h-4 w-4 text-blue-500" />
              <div>
                <div className="text-sm font-medium">{cells.length.toLocaleString()}</div>
                <div className="text-xs text-muted-foreground">Spots</div>
              </div>
            </div>
            <div className="flex items-center gap-2 p-3 bg-muted/50 rounded-lg">
              <Flame className="h-4 w-4 text-red-500" />
              <div>
                <div className="text-sm font-medium">{cells.length ? maxCount : 0}</div>
                <div className="text-xs text-muted-foreground">Clicks in busiest spot</div>
              </div>
            </div>
            <div className="flex items-center gap-2 p-3 rounded-lg border border-green-500/30 bg-green-500/10">
              <Eye className="h-4 w-4 text-green-600" />
              <div>
                <div className="text-sm font-medium text-green-800 dark:text-green-300">{aboveFoldPercentage}%</div>
                <div className="text-xs text-green-700 dark:text-green-400">In first screen</div>
              </div>
            </div>
            <div className="flex items-center gap-2 p-3 rounded-lg border border-blue-500/30 bg-blue-500/10">
              <TrendingDown className="h-4 w-4 text-blue-600" />
              <div>
                <div className="text-sm font-medium text-blue-800 dark:text-blue-300">{belowFoldPercentage}%</div>
                <div className="text-xs text-blue-700 dark:text-blue-400">After scrolling</div>
              </div>
            </div>
            <div className="flex items-center gap-2 p-3 bg-muted/50 rounded-lg">
              <div>
                <div className="text-sm font-medium">{periodLabel ?? `Last ${filters?.days ?? 365} days`}</div>
                <div className="text-xs text-muted-foreground">Period</div>
              </div>
            </div>
          </div>

          {capped && (
            <p className="text-xs text-muted-foreground">
              Showing the newest {HEATMAP_POINT_LIMIT.toLocaleString()} clicks. Shorten the period to see an older stretch.
            </p>
          )}

          {/* View Mode Tabs */}
          <Tabs value={viewMode} onValueChange={(value) => setViewMode(value as 'heatmap' | 'points')}>
            <TabsList>
              <TabsTrigger value="heatmap">Heatmap</TabsTrigger>
              <TabsTrigger value="points">Spots</TabsTrigger>
            </TabsList>

            <TabsContent value="heatmap" className="mt-4 space-y-2">
              {currentScreenshot && (
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    {getDeviceIcon(screenshotDevice || 'desktop')}
                    Screenshot {screenshotDevice && screenshotDevice !== 'all' ? `(${screenshotDevice}) ` : ''}
                    taken {new Date(currentScreenshot.timestamp).toLocaleDateString('sv-SE')}
                  </span>
                  <span>Scroll inside the frame to see the whole page.</span>
                </div>
              )}
              {variant !== 'clean' && (
                <div className="p-2 rounded border border-blue-500/30 bg-blue-500/10 text-xs text-blue-800 dark:text-blue-300">
                  {variant === 'banner'
                    ? 'Reference image with the cookie banner open. Clicks are only recorded after consent, so none of them were made with the banner showing.'
                    : 'Reference image of the logged-in page. Clicks are not marked as logged in or out, so all clicks on this address are drawn on it and may not line up.'}
                </div>
              )}
              {legacyCleanShot && (
                <div className="p-2 rounded border border-yellow-500/30 bg-yellow-500/10 text-xs text-yellow-800 dark:text-yellow-300">
                  This screenshot was taken before the cookie banner was hidden and may show it. Update the screenshot.
                </div>
              )}
              {layoutMismatch && (
                <div className="p-2 rounded border border-yellow-500/30 bg-yellow-500/10 text-xs text-yellow-800 dark:text-yellow-300">
                  No {deviceFilter} screenshot of this page yet, so the {screenshotDevice || 'desktop'} layout is shown.
                  {' '}{deviceFilter} clicks follow the {deviceFilter} layout and will not line up. Take a {deviceFilter} screenshot.
                </div>
              )}

              {/* The page at its own proportions; clicks are percent of the whole page, so they line up. */}
              <div className="max-h-[800px] overflow-y-auto rounded-lg border bg-muted/30">
                <div
                  className="relative w-full"
                  style={currentScreenshot ? undefined : { paddingTop: `${Math.min(canvasAspect ?? 150, 600)}%` }}
                >
                  {currentScreenshot && (
                    <img
                      src={currentScreenshot.url}
                      alt="Page screenshot"
                      className="block w-full h-auto"
                    />
                  )}

                  {!currentScreenshot && (
                    <div className="absolute inset-x-0 top-0 flex flex-col items-center text-center p-8 text-muted-foreground">
                      <Camera className="h-10 w-10 mb-3" />
                      <h3 className="text-base font-medium text-foreground mb-1">No screenshot of this page</h3>
                      <p className="text-sm max-w-md mb-4">
                        The clicks are drawn on a blank page of the same shape.{' '}
                        {variant === 'logged_in'
                          ? 'Upload a screenshot of the logged-in page to see them on it.'
                          : 'Take a screenshot to see them on the actual design.'}
                      </p>
                      {variant !== 'logged_in' && <Button onClick={handleTakeScreenshot} disabled={screenshotLoading || !siteId} size="sm">
                        {screenshotLoading ? (
                          <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                          <Camera className="h-4 w-4 mr-2" />
                        )}
                        {screenshotLoading ? 'Taking screenshot...' : 'Take screenshot'}
                      </Button>}
                    </div>
                  )}

                  {foldPercent != null && cells.length > 0 && (
                    <div
                      className="absolute inset-x-0 border-t-2 border-dashed border-foreground/60 pointer-events-none z-10"
                      style={{ top: `${foldPercent}%` }}
                    >
                      <span className="absolute -top-3 right-2 text-xs font-medium bg-background/90 text-foreground px-2 py-0.5 rounded shadow">
                        Typical first screen
                      </span>
                    </div>
                  )}

                  <div className="absolute inset-0 z-20">
                    {cells.map((cell) => {
                      const rgb = getHeatColor(cell.count);
                      const size = 18 + Math.round((cell.count / maxCount) * 22);
                      return (
                        <div
                          key={`${cell.x},${cell.y}`}
                          className="absolute rounded-full"
                          style={{
                            left: `${cell.x}%`,
                            top: `${cell.y}%`,
                            width: size,
                            height: size,
                            transform: 'translate(-50%, -50%)',
                            background: `radial-gradient(circle, rgba(${rgb}, 0.85) 0%, rgba(${rgb}, 0.45) 55%, rgba(${rgb}, 0) 100%)`,
                          }}
                          title={`${cell.count} ${cell.count === 1 ? 'click' : 'clicks'} • ${cell.x}% across, ${cell.y}% down the page • ${cell.aboveFold} in the visitor's first screen`}
                        />
                      );
                    })}
                  </div>

                  {heatmapData.length === 0 && (
                    <div className="absolute inset-x-0 top-0 z-30 flex justify-center p-6">
                      <div className="bg-background/95 border rounded-lg p-6 max-w-md shadow">
                        <h3 className="text-lg font-medium text-foreground mb-2">No {interactionLabel} in this selection</h3>
                        <p className="text-sm text-muted-foreground">
                          No {interactionLabel} were recorded for this page{deviceFilter !== 'all' ? ` on ${deviceFilter}` : ''} in the selected period.
                        </p>
                        <ul className="mt-4 text-xs text-muted-foreground text-left list-disc pl-5 space-y-1">
                          <li>Install the CortIQ tracking script or the WordPress plugin on the site (Setup tab).</li>
                          <li>Heatmap data is recorded only for visitors who accept analytics cookies.</li>
                          <li>Pick another device, a page with traffic above, or widen the period in the filters below.</li>
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </TabsContent>

            <TabsContent value="points" className="mt-4">
              <div className="space-y-4">
                {cells.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    No data to display
                  </div>
                ) : (
                  <div className="grid gap-2 max-h-[400px] overflow-y-auto">
                    {cells.slice(0, 50).map((cell) => (
                      <div key={`${cell.x},${cell.y}`} className="flex items-center justify-between p-3 bg-muted/30 rounded-lg">
                        <div className="flex items-center gap-3">
                          <div className={`w-4 h-4 rounded-full ${getIntensityColor(cell.count)}`}></div>
                          <div className="text-sm">
                            {cell.x}% across, {cell.y}% down the page
                            <span className="ml-2 text-xs text-muted-foreground">
                              {cell.aboveFold === cell.count
                                ? 'first screen'
                                : cell.aboveFold === 0 ? 'after scrolling' : `${cell.aboveFold} of ${cell.count} in first screen`}
                            </span>
                          </div>
                        </div>
                        <Badge variant="secondary">
                          {cell.count}×
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>
          </Tabs>

          {/* Legend */}
          <div className="space-y-3 pt-4 border-t">
            <div className="flex items-center gap-4 flex-wrap">
              <span className="text-sm font-medium text-muted-foreground">Clicks per spot, relative to the busiest:</span>
              <div className="flex items-center gap-3 flex-wrap">
                {[
                  ['bg-blue-500', 'Low'],
                  ['bg-yellow-500', 'Medium'],
                  ['bg-orange-500', 'High'],
                  ['bg-red-500', 'Very high'],
                  ['bg-red-600', 'Highest'],
                ].map(([cls, label]) => (
                  <div key={label} className="flex items-center gap-2">
                    <div className={`w-4 h-4 rounded-full ${cls}`}></div>
                    <span className="text-xs">{label}</span>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              First screen = the part of the page each visitor saw before scrolling, measured with their own window size.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
