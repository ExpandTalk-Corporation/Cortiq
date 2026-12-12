// src/contexts/DashboardFiltersContext.tsx
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { type DashboardFilters, parseFilters, rangeBounds, writeFilters } from '@/lib/dashboard/filters';
import { normalizeTimeZone } from '@/lib/siteTime';

interface Ctx {
  filters: DashboardFilters;
  setFilters: (patch: Partial<DashboardFilters>) => void;
  /** Calendar days of the range as browser-local Dates (for pickers and labels). */
  dateRange: { from: Date; to: Date };
  /** The selected site's IANA timezone; report days follow it. */
  timeZone: string;
  /** [start, end) instants of the range in the site's timezone, as UTC ISO strings. */
  bounds: { start: string; end: string };
}
const DashboardFiltersContext = createContext<Ctx | null>(null);

export function DashboardFiltersProvider({ children, timeZone }: { children: ReactNode; timeZone?: string | null }) {
  const tz = normalizeTimeZone(timeZone);
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseFilters(params, new Date(), tz), [params, tz]);
  const setFilters = useCallback((patch: Partial<DashboardFilters>) => {
    setParams((prev) => writeFilters(prev, { ...parseFilters(prev, new Date(), tz), ...patch }), { replace: true });
  }, [setParams, tz]);
  const dateRange = useMemo(() => ({
    from: new Date(`${filters.from}T00:00:00`),
    to: new Date(`${filters.to}T23:59:59`),
  }), [filters.from, filters.to]);
  const bounds = useMemo(() => rangeBounds(filters.from, filters.to, tz), [filters.from, filters.to, tz]);
  return (
    <DashboardFiltersContext.Provider value={{ filters, setFilters, dateRange, timeZone: tz, bounds }}>
      {children}
    </DashboardFiltersContext.Provider>
  );
}

export function useDashboardFilters(): Ctx {
  const ctx = useContext(DashboardFiltersContext);
  if (!ctx) throw new Error('useDashboardFilters must be used inside DashboardFiltersProvider');
  return ctx;
}

/** Same as useDashboardFilters, but null outside the dashboard (shared widgets that also render elsewhere). */
export function useOptionalDashboardFilters(): Ctx | null {
  return useContext(DashboardFiltersContext);
}
