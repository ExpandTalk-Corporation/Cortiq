import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { FileText } from "lucide-react";

interface PageTypeCount {
  page_type: string;
  sessions_count: number;
}

interface AIAgentFunnelProps {
  funnel: PageTypeCount[];
  totalSessions: number;
}

const PAGE_TYPE_LABELS: Record<string, string> = {
  landing: 'Home page',
  category: 'Category',
  product: 'Product',
  checkout: 'Checkout',
  conversion: 'Thank-you page',
  other: 'Other pages',
};
const ORDER = ['landing', 'category', 'product', 'checkout', 'conversion', 'other'];

/**
 * How many agent sessions opened each page type. Not a funnel: the counts say nothing about the order pages were
 * opened in, so no drop-off between two types is shown.
 */
export const AIAgentFunnel = ({ funnel, totalSessions }: AIAgentFunnelProps) => {
  const rows = [...(funnel ?? [])].sort((a, b) => ORDER.indexOf(a.page_type) - ORDER.indexOf(b.page_type));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5" />
          Page types agents opened
        </CardTitle>
        <CardDescription>
          {rows.length === 0
            ? 'No agent sessions in the selected period.'
            : 'Share of agent sessions that opened at least one page of each type. The type is judged from the page address. The order of the pages is not known, so this is not a funnel.'}
        </CardDescription>
      </CardHeader>
      {rows.length > 0 && (
        <CardContent className="space-y-4">
          {rows.map((row) => {
            const share = totalSessions > 0 ? Math.min(100, (row.sessions_count / totalSessions) * 100) : null;
            const label = PAGE_TYPE_LABELS[row.page_type] ?? row.page_type;
            return (
              <div key={row.page_type} className="space-y-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium">{label}</span>
                  <span className="tabular-nums">
                    {row.sessions_count} {row.sessions_count === 1 ? 'session' : 'sessions'}
                    {share !== null && <span className="text-muted-foreground"> · {share.toFixed(0)}%</span>}
                  </span>
                </div>
                <Progress value={share ?? 0} className="h-2" aria-label={label} />
              </div>
            );
          })}
          <p className="border-t pt-3 text-sm text-muted-foreground">Agent sessions in total: {totalSessions}</p>
        </CardContent>
      )}
    </Card>
  );
};
