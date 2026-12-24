import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Coins, ShoppingCart, TrendingUp, Users, type LucideIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useEcommerceSummary } from "@/hooks/useEcommerceSummary";
import { formatAmount } from "@/lib/ecommerceSummary";
import { LoadError } from "../LoadError";
import { NotMeasured } from "../NotMeasured";

interface EcommerceTabProps {
  selectedSiteId: string | null;
}

function Metric({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function FunnelStep({ label, value, of }: { label: string; value: number; of: number }) {
  const share = of > 0 ? Math.min(100, (value / of) * 100) : 0;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="font-medium">{label}</span>
        <span className="font-bold">{value.toLocaleString("en")}</span>
      </div>
      <div className="w-full bg-secondary h-2 rounded-full overflow-hidden" aria-hidden="true">
        <div className="h-full bg-primary" style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}

const HOW_TO = "Mark the order button or the thank-you page with data-wfa-conversion, data-wfa-value, data-wfa-currency and data-wfa-order-id, or send the events to the e-commerce API.";

export const EcommerceTab = ({ selectedSiteId }: EcommerceTabProps) => {
  // Counted in the database: the old browser count stopped at PostgREST's 1000-row limit.
  const { data, isLoading, error, refetch } = useEcommerceSummary(selectedSiteId);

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
  if (error || !data) return <LoadError error={error} what="e-commerce" onRetry={refetch} />;

  const steps = [data.productViews, data.addToCarts, data.checkouts, data.purchases];
  const widest = Math.max(...steps);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">E-commerce Analytics</h2>
        <p className="text-muted-foreground">
          Orders from visits with analytics consent. An order id counts once, and each currency has its own total.
        </p>
      </div>

      {widest === 0 ? (
        <Card><CardContent className="pt-6"><NotMeasured hint={`No shop events in this period. ${HOW_TO}`} /></CardContent></Card>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Metric title="Revenue" icon={Coins}>
              {data.byCurrency.length === 0
                ? <NotMeasured label="No orders" hint="No purchases were recorded in this period." />
                : data.byCurrency.map((c) => (
                  <div key={c.currency ?? "none"} className="text-2xl font-bold">{formatAmount(c.revenue, c.currency)}</div>
                ))}
            </Metric>
            <Metric title="Number of purchases" icon={ShoppingCart}>
              <div className="text-2xl font-bold">{data.purchases.toLocaleString("en")}</div>
            </Metric>
            <Metric title="Average order value" icon={TrendingUp}>
              {data.byCurrency.some((c) => c.avgOrderValue !== null)
                ? data.byCurrency.map((c) => c.avgOrderValue !== null && (
                  <div key={c.currency ?? "none"} className="text-2xl font-bold">{formatAmount(c.avgOrderValue, c.currency)}</div>
                ))
                : <NotMeasured hint="No order amounts in this period." />}
            </Metric>
            <Metric title="Conversion rate" icon={Users}>
              {data.conversionRate === null
                ? <NotMeasured hint="Send view_item events to see how many visits that viewed a product also bought." />
                : (
                  <>
                    <div className="text-2xl font-bold">{data.conversionRate}%</div>
                    <p className="text-xs text-muted-foreground">Of visits that viewed a product</p>
                  </>
                )}
            </Metric>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Top products</CardTitle>
              <CardDescription>
                {data.byCurrency.length > 1 ? "Ranked by purchases, as there is more than one currency" : "Ranked by revenue"}.
                {" "}Each order counts for its first product.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {data.topProducts.length === 0 && <NotMeasured hint="No events carry a product id." />}
              <ol className="space-y-2">
                {data.topProducts.map((product, index) => (
                  <li key={product.id} className="flex items-center justify-between p-3 bg-secondary/30 rounded-lg">
                    <div className="flex items-center gap-3">
                      <span className="font-bold text-lg text-muted-foreground">#{index + 1}</span>
                      <div>
                        <p className="font-medium">{product.name ?? product.id}</p>
                        <p className="text-sm text-muted-foreground">{product.category}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      {product.byCurrency.map((c) => (
                        <p key={c.currency ?? "none"} className="font-bold">{formatAmount(c.revenue, c.currency)}</p>
                      ))}
                      <p className="text-sm text-muted-foreground">{product.purchases} purchases • {product.views} views</p>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Shop events</CardTitle>
              <CardDescription>Number of events per step, not visits</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <FunnelStep label="Product views" value={data.productViews} of={widest} />
              <FunnelStep label="Added to cart" value={data.addToCarts} of={widest} />
              <FunnelStep label="Checkouts started" value={data.checkouts} of={widest} />
              <FunnelStep label="Completed purchases" value={data.purchases} of={widest} />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
};
