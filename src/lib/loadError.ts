// Short, readable text for a failed read. Supabase errors are plain objects ({ message, code }), not Errors.
export function loadErrorText(error: unknown, max = 160): string {
  const e = error as { message?: unknown; code?: unknown } | string | null | undefined;
  const message = typeof e === 'string' ? e : typeof e?.message === 'string' ? e.message : '';
  const code = typeof e === 'object' && e && typeof e.code === 'string' && e.code ? ` (${e.code})` : '';
  const text = message.replace(/\s+/g, ' ').trim() || 'Unknown error';
  return (text.length > max ? `${text.slice(0, max - 1)}…` : text) + code;
}
