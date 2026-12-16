// src/components/dashboard/setup/AggregateOnlyNotice.tsx
// Shown instead of "install the tracking script" on tabs that need consent-based data (Social, AI, LTV)
// when the site runs only the aggregate beacon: aggregate measurement is on and spa-tracking.js
// recorded no visit in the last 30 days. Copy rule: "designed to not require consent" — never a
// compliance claim.
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Sparkles } from 'lucide-react';

interface AggregateOnlyNoticeProps {
  /** What this tab needs, e.g. "AI referrals per visit". */
  needs: string;
  /** What aggregate measurement does give on this tab, e.g. "Daily AI-assistant referral totals are shown above." */
  aggregateHas?: string;
  onNavigate?: (tab: string) => void;
}

export function AggregateOnlyNotice({ needs, aggregateHas, onNavigate }: AggregateOnlyNoticeProps) {
  return (
    <Card className="border-dashed">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-muted-foreground" />
          This site only measures aggregates
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-muted-foreground">
        <p>
          Aggregate measurement is on, and the tracking script recorded no visits in the last 30 days. This tab needs{' '}
          {needs}, which aggregate measurement does not collect.
        </p>
        <p>
          Aggregate measurement is designed to not require consent: it keeps daily totals of page views, visits, sources and
          goals, without cookies or visitor IDs. So there are no sessions, no pages or referral per visit, no lifetime value
          and no individual conversions. The totals are in Overview.{aggregateHas ? ` ${aggregateHas}` : ''}
        </p>
        <p>
          To fill this tab, add a consent banner and the tracking script (spa-tracking.js). Visitors who accept analytics are
          then recorded here; aggregate measurement keeps counting the rest.
        </p>
        {onNavigate && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" variant="outline" onClick={() => onNavigate('overview')}>Open Overview</Button>
            <Button size="sm" variant="outline" onClick={() => onNavigate('setup')}>Open setup</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
