import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DollarSign, ShoppingCart, TrendingUp, Users } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useEcommerceSummary } from "@/hooks/useEcommerceSummary";

interface EcommerceTabProps {
  selectedSiteId: string | null;
}

export const EcommerceTab = ({ selectedSiteId }: EcommerceTabProps) => {
  // Counted in the database: the old browser count stopped at PostgREST's 1000-row limit.
  const { data: ecommerceData, isLoading } = useEcommerceSummary(selectedSiteId);

  if (!selectedSiteId) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>E-commerce Analytics</CardTitle>
          <CardDescription>Select a site to view e-commerce data</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">E-commerce Analytics</h2>
        <p className="text-muted-foreground">GDPR-compatible e-commerce tracking</p>
      </div>

      {/* Metrics Overview */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Total Revenue</CardTitle>
            <DollarSign className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {ecommerceData?.metrics.totalRevenue.toLocaleString('sv-SE')} kr
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Number of Purchases</CardTitle>
            <ShoppingCart className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{ecommerceData?.metrics.totalPurchases}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Average Order Value</CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {ecommerceData?.metrics.avgOrderValue.toLocaleString('sv-SE')} kr
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">Conversion Rate</CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{ecommerceData?.metrics.conversionRate}%</div>
          </CardContent>
        </Card>
      </div>

      {/* Top Products */}
      <Card>
        <CardHeader>
          <CardTitle>Top Products</CardTitle>
          <CardDescription>Ranked by revenue</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {ecommerceData?.topProducts.map((product: any, index: number) => (
              <div key={product.id} className="flex items-center justify-between p-3 bg-secondary/30 rounded-lg">
                <div className="flex items-center gap-3">
                  <span className="font-bold text-lg text-muted-foreground">#{index + 1}</span>
                  <div>
                    <p className="font-medium">{product.name}</p>
                    <p className="text-sm text-muted-foreground">{product.category}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-bold">{product.revenue.toLocaleString('sv-SE')} kr</p>
                  <p className="text-sm text-muted-foreground">
                    {product.purchases} purchases • {product.views} views
                  </p>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Shopping Funnel */}
      <Card>
        <CardHeader>
          <CardTitle>Shopping Funnel</CardTitle>
          <CardDescription>How users move through the purchase process</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-medium">Product views</span>
              <span className="font-bold">{ecommerceData?.metrics.productViews}</span>
            </div>
            <div className="w-full bg-secondary h-2 rounded-full overflow-hidden">
              <div className="h-full bg-primary" style={{ width: '100%' }} />
            </div>

            <div className="flex items-center justify-between">
              <span className="font-medium">Added to cart</span>
              <span className="font-bold">{ecommerceData?.metrics.addToCarts}</span>
            </div>
            <div className="w-full bg-secondary h-2 rounded-full overflow-hidden">
              <div 
                className="h-full bg-primary" 
                style={{ 
                  width: `${((ecommerceData?.metrics.addToCarts || 0) / (ecommerceData?.metrics.productViews || 1)) * 100}%` 
                }} 
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="font-medium">Completed purchases</span>
              <span className="font-bold">{ecommerceData?.metrics.totalPurchases}</span>
            </div>
            <div className="w-full bg-secondary h-2 rounded-full overflow-hidden">
              <div 
                className="h-full bg-green-500" 
                style={{ 
                  width: `${((ecommerceData?.metrics.totalPurchases || 0) / (ecommerceData?.metrics.productViews || 1)) * 100}%` 
                }} 
              />
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};
