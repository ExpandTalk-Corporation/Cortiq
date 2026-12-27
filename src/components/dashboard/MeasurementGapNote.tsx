// Which days a total leaves out (spec 2026-12-16 §16). Silent when every day was measured.
import { gapSentence, type MissingDays } from '@/lib/dataQuality';

export function MeasurementGapNote({ missing, error }: { missing: MissingDays; error?: unknown }) {
  const text = error
    ? 'Could not check which days were measured. The totals may leave out days without measurement.'
    : gapSentence(missing);
  return text ? <p role="note" className="text-xs text-muted-foreground">{text}</p> : null;
}
