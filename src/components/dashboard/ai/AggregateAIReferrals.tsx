// AI tab: AI-assistant referrals from aggregate measurement. Mirrors the Social tab's aggregate counts card.
// Copy rule: "designed to not require consent", never a compliance claim.
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Sparkles } from 'lucide-react';
import { AI_REFERRAL_PLATFORM_LABEL, type AiAggregateReferrals } from '@/lib/aiAggregateReferrals';

const fmt = (n: number) => n.toLocaleString('en-US');
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–');

interface AggregateAIReferralsProps {
  data: AiAggregateReferrals;
  /** True when consent-based AI numbers are shown above the card. */
  alongsideConsented: boolean;
}

export function AggregateAIReferrals({ data, alongsideConsented }: AggregateAIReferralsProps) {
  const rows = data.platforms;
  return (
    <Card className="border-dashed">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-muted-foreground" /> AI referrals, aggregate (consent-free) counts
          <Badge variant="outline" className="text-[10px]">Aggregate</Badge>
        </CardTitle>
        <CardDescription>
          Visits that came from an AI assistant (referrer or utm_source), from aggregate measurement, which is designed to
          not require consent: daily totals without cookies or visitor IDs, so there are no pages or sessions per visit.
          {alongsideConsented && ' They also include visits that the consent-based numbers above miss, so the two are not comparable one-to-one.'}
          {' '}Not affected by the URL or segment filter.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No AI-referred visits in the aggregate counts for this period.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground border-b">
                <th className="text-left font-medium py-2 pr-3">AI assistant</th>
                <th className="text-right font-medium py-2 px-2">Visits</th>
                <th className="text-right font-medium py-2 px-2">Daily visitors (sum)</th>
                <th className="text-right font-medium py-2 px-2">Engaged visits</th>
                <th className="text-right font-medium py-2 pl-2">Goal conversions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.platform} className="border-b last:border-0">
                  <td className="py-2 pr-3">{AI_REFERRAL_PLATFORM_LABEL[r.platform]}</td>
                  <td className="text-right py-2 px-2">{fmt(r.visits)}</td>
                  <td className="text-right py-2 px-2">{fmt(r.visitors)}</td>
                  <td className="text-right py-2 px-2">{fmt(r.engagedVisits)} <span className="text-xs text-muted-foreground">({pct(r.engagedVisits, r.visits)})</span></td>
                  <td className="text-right py-2 pl-2">{fmt(r.conversions)}</td>
                </tr>
              ))}
              {rows.length > 1 && (
                <tr className="font-medium">
                  <td className="py-2 pr-3">Total</td>
                  <td className="text-right py-2 px-2">{fmt(data.totals.visits)}</td>
                  <td className="text-right py-2 px-2 text-muted-foreground">–</td>
                  <td className="text-right py-2 px-2">{fmt(data.totals.engagedVisits)} <span className="text-xs text-muted-foreground">({pct(data.totals.engagedVisits, data.totals.visits)})</span></td>
                  <td className="text-right py-2 pl-2">{fmt(data.totals.conversions)}</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
