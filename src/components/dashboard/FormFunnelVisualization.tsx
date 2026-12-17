import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormFunnel } from '@/hooks/useFormAnalytics';

interface FormFunnelVisualizationProps {
  siteId: string;
  formId: string;
  formName?: string;
}

const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

/** How far visitors with consent got in one form: fields filled 1..N, then submitted. */
export function FormFunnelVisualization({ siteId, formId, formName }: FormFunnelVisualizationProps) {
  const { data, isLoading, error } = useFormFunnel(siteId, formId);

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (error) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Form funnel</CardTitle>
          <CardDescription>Could not load the form funnel. Try again later.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (!data || data.starts === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Form funnel</CardTitle>
          <CardDescription>No form sessions for {formName || formId} in the selected period.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const rows = [
    ...data.steps.map((s) => ({ label: `${s.fields} ${s.fields === 1 ? 'field' : 'fields'} filled`, value: s.sessions })),
    { label: 'Submitted', value: data.submitted },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Form funnel: {formName || formId}</CardTitle>
        <CardDescription>
          {data.starts.toLocaleString()} form sessions with consent, {data.period.from} – {data.period.to}.
          Each row counts sessions that got at least that far.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((row) => (
          <div key={row.label} className="space-y-1">
            <div className="flex justify-between text-sm">
              <span>{row.label}</span>
              <span className="font-medium">
                {row.value.toLocaleString()} ({pct(row.value, data.starts).toFixed(1)}%)
              </span>
            </div>
            <Progress value={pct(row.value, data.starts)} className="h-2" />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
