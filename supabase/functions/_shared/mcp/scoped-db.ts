// The only data access a tool handler gets (spec §5.2). Site comes from the key, handlers never see the client.
import { readAll, readAllIn } from '../read-all.ts';
import type { DbClient, QueryBuilder, ScopedDb, SiteRow } from './types.ts';
import { MAX_ROWS } from './tools/common.ts';

// Tables without a site_id column: reachable only through site() / bySessions().
const NOT_SITE_SCOPED = new Set(['sites', 'user_interactions']);

export function scopedDb(client: DbClient, siteId: string, tables: readonly string[]): ScopedDb {
  const declared = new Set(tables);
  const issued = new WeakSet<readonly string[]>();
  const need = (t: string) => { if (!declared.has(t)) throw new Error(`table ${t} not declared for this tool`); };

  return Object.freeze({
    select(table: string, columns: string, options?: { count?: 'exact'; head?: boolean }): QueryBuilder {
      need(table);
      if (NOT_SITE_SCOPED.has(table)) throw new Error(`table ${table} is not site-scoped`);
      // Reject embedded/nested PostgREST selects and '*' — a handler must name every column it reads
      // so it can never silently traverse beyond its declared table. Aliases ('alias:column') stay
      // allowed: site() relies on 'name:site_name'.
      if (/[()*]/.test(columns)) throw new Error('embedded select not allowed');
      return client.from(table).select(columns, options).eq('site_id', siteId);
    },

    async site(): Promise<SiteRow | null> {
      need('sites');
      const { data, error } = await client.from('sites')
        .select('id, name:site_name, domain, created_at').eq('id', siteId).limit(1);
      if (error) throw new Error('sites read failed');
      return (data?.[0] as SiteRow | undefined) ?? null;
    },

    async siteSessionIds(since: string, until: string, max = 5000): Promise<readonly string[]> {
      need('tracking_sessions');
      // tracking_sessions.id is the UUID primary key that page_views.session_id and
      // user_interactions.session_id actually reference (tracking_sessions.session_id is a separate,
      // client-generated TEXT value — never usable in a uuid filter, and never a safe capability token).
      const { data, error } = await readAll(() => client.from('tracking_sessions').select('id')
        .eq('site_id', siteId).gte('started_at', since).lt('started_at', until), max);
      if (error) throw new Error('tracking_sessions read failed');
      const ids = Object.freeze((data ?? []).map((r) => r.id).filter((v): v is string => typeof v === 'string' && v !== ''));
      issued.add(ids);
      return ids;
    },

    async bySessions(table: string, columns: string, ids: readonly string[], extra?: (q: QueryBuilder) => QueryBuilder) {
      need(table);
      if (!issued.has(ids)) throw new Error('session ids must come from siteSessionIds of this scope');
      if (ids.length === 0) return { data: [], error: null };
      const res = await readAllIn([...ids], (chunk) => {
        let q = client.from(table).select(columns).in('session_id', chunk);
        if (!NOT_SITE_SCOPED.has(table)) q = q.eq('site_id', siteId);
        return extra ? extra(q) : q;
      }, 200, MAX_ROWS);
      if (res.error) throw new Error(`${table} read failed`);
      return res;
    },
  });
}
