// Reads every row of a filtered query. Hosted PostgREST returns at most 1,000 rows per request and
// says nothing when it cuts the answer, so a total built from one request is silently wrong.
// Prefer an RPC or an exact head count; use this where the rows themselves are needed.
// No '@/' imports: tests import this file directly.

export const PAGE_SIZE = 1000;
/** Safety maximum so one view cannot pull an unbounded table into the browser. Show `rowLimitNote` when reached. */
export const MAX_ROWS = 50_000;

export interface AllRows<T> {
  rows: T[];
  /** True when more rows exist than the maximum: totals built from `rows` are then lower bounds. */
  truncated: boolean;
}

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

/**
 * `page(from, to)` runs the query with `.range(from, to)`. The query must have a stable, unique order
 * (e.g. `.order('created_at').order('id')`); without one, pages can overlap or skip rows.
 * Throws the first error: a partial read is never returned as a full one.
 */
export async function readAllRows<T>(
  page: (from: number, to: number) => Page<T>,
  { pageSize = PAGE_SIZE, maxRows = MAX_ROWS }: { pageSize?: number; maxRows?: number } = {},
): Promise<AllRows<T>> {
  const rows: T[] = [];
  while (rows.length < maxRows) {
    const from = rows.length;
    const want = Math.min(pageSize, maxRows - from);
    const { data, error } = await page(from, from + want - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < want) return { rows, truncated: false };
  }
  const { data, error } = await page(maxRows, maxRows);
  if (error) throw error;
  return { rows, truncated: (data?.length ?? 0) > 0 };
}

export const rowLimitNote = (maxRows = MAX_ROWS) =>
  `Only the first ${maxRows.toLocaleString('en-US')} rows were read. Totals are lower bounds; choose a shorter period for exact numbers.`;
