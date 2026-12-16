// Every table that holds observation evidence or policy excerpts and how it is pruned (spec 2026-12-02 §11.10, AC28).
// tests/foundation/retention-contract.test.mjs checks each rule against the migrations.
export const EVIDENCE_TABLES = {
  tracking_check_observations: { rule: 'retention_function', fn: 'tracking_check_retention', interval: '90 days' },
  // Sanitised host + path only (PR 0); deleted with its run (user delete or account deletion).
  tracking_check_findings: { rule: 'follows', parent: 'tracking_check_runs', reason: 'sanitised summary evidence, lives as long as the report' },
  // Owner-only risk section (phase 3); deleted with its run.
  tracking_check_owner_risk: { rule: 'follows', parent: 'tracking_check_runs', reason: 'owner-only risk section, lives as long as the report' },
} as const;
