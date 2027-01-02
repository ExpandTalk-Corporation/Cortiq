import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FORM_SYSTEM_GUIDES } from '@/lib/formSystemGuides';

/** How CortIQ measures a form system. There is nothing to save here: measurement comes from the tracking script. */
export function SystemSpecificConfig({ systemType, onOpenGoals }: { systemType: string; onOpenGoals: () => void }) {
  const guide = FORM_SYSTEM_GUIDES[systemType] ?? FORM_SYSTEM_GUIDES.custom;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{guide.name}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {guide.noConnection && (
          <p role="note" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            <strong>No connection to {guide.name} yet.</strong> CortIQ does not send leads to {guide.name} or read from it.
            The form on your site can still be measured like any other form.
          </p>
        )}
        <ol className="space-y-3">
          {guide.steps.map((step, index) => (
            <li key={step} className="flex items-start gap-3">
              <Badge variant="outline" className="mt-0.5">{index + 1}</Badge>
              <p className="text-sm">{step}</p>
            </li>
          ))}
        </ol>
        <p className="text-sm text-muted-foreground">There are no settings to save for {guide.name} on this page.</p>
        <Button type="button" onClick={onOpenGoals}>Open conversion goals</Button>
      </CardContent>
    </Card>
  );
}
