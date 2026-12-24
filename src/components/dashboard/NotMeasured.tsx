// A metric without a source in the period: missing data, never a zero (CLAUDE.md, "Not measured").
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@/lib/utils';

/** Link to another dashboard tab that keeps the site and the filters in the URL. */
function TabLink({ tab, children }: { tab: string; children: string }) {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return <Link to={{ pathname, search: `?${params}` }} className="underline underline-offset-2">{children}</Link>;
}

export function NotMeasured({ hint, tab, action = 'Set it up', label = 'Not measured', className }: {
  /** One short line: how to start measuring this. */
  hint: string;
  /** Dashboard tab (?tab=) where the setup is done. */
  tab?: string;
  action?: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('space-y-1', className)}>
      <p className="text-lg font-semibold text-muted-foreground">{label}</p>
      <p className="text-xs text-muted-foreground">
        {hint}{tab && <>{' '}<TabLink tab={tab}>{action}</TabLink></>}
      </p>
    </div>
  );
}
