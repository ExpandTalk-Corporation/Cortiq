// Shared MCP types. Type-only module: import with `import type` (Node type stripping in foundation tests).

export type Permission = 'analytics:read' | 'records:read' | 'ga4:read' | 'sql:execute';
export type DataClass = 'aggregate' | 'paths' | 'bot_traffic' | 'schema';
export type ErrorCode =
  | 'unauthorized' | 'auth_unavailable' | 'rate_limited' | 'rate_limit_unavailable' | 'denied_permission'
  | 'denied_site' | 'not_enabled' | 'invalid_input' | 'unknown_tool' | 'method_not_found' | 'tool_failed'
  | 'invalid_json' | 'invalid_request' | 'payload_too_large';

export interface PropSchema {
  type: 'string' | 'integer' | 'number' | 'boolean';
  description?: string;
  enum?: readonly string[];
  format?: 'date' | 'uuid';
  minimum?: number;
  maximum?: number;
  maxLength?: number;
}
export interface ObjectSchema {
  type: 'object';
  properties: Record<string, PropSchema>;
  required?: readonly string[];
  additionalProperties: false;
}

export interface ToolMeta {
  name: string;               // ^cortiq_[a-z0-9_]+$
  title: string;
  group: 'Sites & Schema' | 'Traffic Baseline' | 'Engagement & Behavior' | 'Forms & Funnels' | 'AI-Native';
  description: string;
  inputSchema: ObjectSchema;  // never contains site_id; the pipeline accepts and strips it
  permission: Permission;
  dataClasses: readonly DataClass[];
  costUnits: number;
  status: 'live' | 'beta';
  tables: readonly string[];  // the only tables ScopedDb lets the handler touch
}

export interface Principal {
  keyId: string;
  primarySiteId: string;
  siteIds: readonly string[];
  permissions: ReadonlySet<Permission>;
  rateLimit: number;
  expiresAt: string | null;
}

export interface DbResult { data: unknown; error: unknown; count?: number | null }
// deno-lint-ignore no-explicit-any
export type QueryBuilder = any;
export interface DbClient {
  from(table: string): QueryBuilder;
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<DbResult>;
}

export interface SiteRow { id: string; name: string | null; domain: string | null; created_at: string | null }
export interface ScopedDb {
  select(table: string, columns: string, options?: { count?: 'exact'; head?: boolean }): QueryBuilder;
  site(): Promise<SiteRow | null>;
  siteSessionIds(since: string, until: string, max?: number): Promise<readonly string[]>;
  bySessions(table: string, columns: string, ids: readonly string[],
             extra?: (q: QueryBuilder) => QueryBuilder): Promise<{ data: Record<string, unknown>[] | null; error: unknown }>;
}

// Extension points for later plans. Plan 1 leaves both empty; Plan 2 adds `ga4` to ToolServices, Plan 3 adds
// `analytics` to ToolServices and `sql_hash`/`normalized_sql` to AuditDetail. Only pipeline.ts builds them.
export interface ToolServices {
  /** funnel_report_core for the authorized site (bound by the pipeline); from/to are inclusive site days. */
  funnelReport?(funnelId: string, from: string, to: string): PromiseLike<DbResult>;
}
// deno-lint-ignore no-empty-interface
export interface AuditDetail {}

/** Errors a handler may throw on purpose. Plan 1: invalid_input. Later plans add codes here, in ErrorCode,
 *  in AuditOutcome and in the mcp_tool_calls outcome CHECK, in one change. */
export type ToolErrorCode = 'invalid_input';

export interface ToolContext {
  db: ScopedDb;
  siteId: string;                                   // already authorized; the only site a handler may name
  now: Date;
  timeZone: string;                                 // the site's report zone (sites.timezone); windows use local days
  principal: Readonly<{ keyId: string; permissions: ReadonlySet<Permission> }>;
  services: ToolServices;                           // built by the pipeline; never a DbClient or service client
  maxRows?: number;                                 // row cap per read (default MAX_ROWS)
  partial?(max: number): void;                      // a read reached the cap: the result is marked partial
  annotate(detail: AuditDetail): void;              // merged into this call's audit row
}
export type ToolHandler = (ctx: ToolContext, input: Record<string, unknown>) => Promise<unknown>;
