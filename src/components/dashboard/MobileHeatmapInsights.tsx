import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Smartphone, Hand, Target } from 'lucide-react';
import { NotMeasured } from '@/components/dashboard/NotMeasured';
import type { HeatmapPoint } from '@/types/dashboard';

interface MobileHeatmapInsightsProps {
  heatmapData: HeatmapPoint[];
  loading?: boolean;
}

export function MobileHeatmapInsights({ heatmapData, loading }: MobileHeatmapInsightsProps) {
  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5" />
            Mobile Analysis
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center h-32">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent"></div>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Filter mobile-only data
  const mobileData = heatmapData.filter(point => 
    point.device_type?.toLowerCase() === 'mobile' || point.is_touch_device
  );

  if (mobileData.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5" />
            Mobile Analysis
          </CardTitle>
          <CardDescription>No mobile data available</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            No mobile interactions found for the selected time period.
          </p>
        </CardContent>
      </Card>
    );
  }

  // Calculate mobile-specific metrics
  const totalMobileInteractions = mobileData.reduce((sum, point) => sum + point.intensity, 0);
  
  // Touch vs click analysis
  const touchInteractions = mobileData.filter(p => p.is_touch_device).reduce((sum, p) => sum + p.intensity, 0);
  const touchPercentage = totalMobileInteractions > 0 ? Math.round((touchInteractions / totalMobileInteractions) * 100) : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="h-5 w-5 text-blue-600" />
          Mobile Analysis
        </CardTitle>
        <CardDescription>
          Clicks drawn in the heatmap above, from mobile and touch devices
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Touch vs Click Statistics */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="flex items-center gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
            <Hand className="h-4 w-4 text-blue-600" />
            <div>
              <div className="text-sm font-medium text-blue-800">{totalMobileInteractions}</div>
              <div className="text-xs text-blue-600">Total mobile interactions</div>
            </div>
          </div>
          <div className="flex items-center gap-2 p-3 bg-green-50 border border-green-200 rounded-lg">
            <Target className="h-4 w-4 text-green-600" />
            <div>
              <div className="text-sm font-medium text-green-800">{touchPercentage}%</div>
              <div className="text-xs text-green-600">Touch interactions</div>
            </div>
          </div>
        </div>

        {/* The heatmap collector stores no device brand, operating system or touch pressure. */}
        <NotMeasured
          label="Brand and operating system: Not measured"
          hint="Heatmap clicks are stored without device brand and operating system. For device types per visit, see"
          tab="analytics"
          action="Analytics"
        />
      </CardContent>
    </Card>
  );
}