# MCP Plan 5 — Response contract and analytics intelligence (stub)

Status: stub, not started · 2026-12-08 · priority P1 (contract) / P2 (intelligence tools) · depends on Plan 1b

**Spec:** `docs/superpowers/specs/2026-12-08-mcp-gap-analysis.md` (P1 Response contract, P2 Intelligence).

## Why a separate plan
- The response contract and new tools are independent of transport and auth (Plan 4); both can run in parallel
  once Plan 1b is merged.
- The intelligence tools call existing RPCs through the Plan 1b minted JWT. Before 1b, several INVOKER RPCs would
  return any site's data under the service role, so this plan must not start before 1b.
- Plan 3's rollups and metric registry (Tasks 7, 15) land here, in the main database, so no second analytics engine
  is needed for P2.

## Scope (to be expanded into tasks)
1. **Envelope** for every tool: `data` + `meta` (`metric_definitions` + `definitions_version`, `method`
   `full|aggregate|server_side|mixed|ga4`, `source`, `period` with timezone, `freshness`, `quality.complete` +
   `reasons`, `untrusted_fields`). Returned as `structuredContent` with a text mirror.
2. **`outputSchema`** per tool, generated from the registry; drift test.
3. **Errors:** domain denials (`site_not_allowed`, `scope_missing`, `rate_limited`, `range_too_large`) as
   `isError: true` results with a stable `code`; protocol errors only for malformed requests.
4. **Metric registry** (`_shared/metrics/`): one definition per metric (GA4-aligned where the dashboard already is),
   versioned; dashboard and MCP read it. Absorbs Plan 3 Task 15.
5. **Intelligence tools on existing RPCs:** `cortiq_overview`, `cortiq_data_quality` (`get_measurement_health`),
   `cortiq_compare_periods`, `cortiq_anomalies`, `cortiq_ai_traffic` (`get_ai_bot_source_breakdown`, registry
   classes), `cortiq_conversion_diagnostics` (goal health, `get_lead_quality_pipeline`, pixel readiness).
6. **Shared logic:** move `src/lib/pixelReadiness.ts` to `_shared/` (re-exported by the dashboard), as done for the
   jurisdiction engine.
7. **Rollups in the main DB** (Plan 3 Task 7) only where an intelligence tool exceeds its latency budget.
8. **Untrusted text:** page titles, paths, UTM values, referrers and form labels are marked in `untrusted_fields`
   and never placed in tool descriptions.

## Tests (to be expanded)
- Parity: each tool equals the dashboard RPC output for the same site and range on synthetic fixtures.
- Isolation: every new tool in the Plan 1/1b isolation suite.
- Contract: schema validation of every tool's `structuredContent`; denial codes.
- Privacy: §5.5 output rules (no raw IPs, no reported-channel data, small-count suppression where the RPC has it).
