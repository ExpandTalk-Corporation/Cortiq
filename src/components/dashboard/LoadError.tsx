// A failed read is shown as a failure with the database's own message, never as zero or an empty list.
import { AlertCircle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { loadErrorText } from '@/lib/loadError';

export function LoadError({ error, onRetry, what }: { error: unknown; onRetry?: () => unknown; what?: string }) {
  return (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>
          <strong>Could not load data{what ? ` (${what})` : ''}.</strong> Database error: {loadErrorText(error)}
        </span>
        {onRetry && <Button type="button" size="sm" variant="outline" onClick={() => { void onRetry(); }}>Try again</Button>}
      </AlertDescription>
    </Alert>
  );
}

/** Shown when readAllRows stopped at its safety maximum. */
export function RowLimitNote({ show, note }: { show: boolean | undefined; note: string }) {
  return show ? <p role="note" className="text-xs text-amber-700 dark:text-amber-400">{note}</p> : null;
}
