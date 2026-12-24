#!/usr/bin/env bash
# Applies the aliased other-apps fixture, re-applies the MCP-era migrations (so default privileges hit them) and
# seeds synthetic data. Local test stack only — refuses any non-local DB URL.
#
# DB_URL defaults to this task's own stack (scripts/mcp-test/start-stack.sh, project id cortiq-mcp-test), never the
# bare `supabase status`, which would answer for whichever stack is currently the CLI's default.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIRST_MCP_MIGRATION="20261224000000"
# Not re-runnable once 20261231200010/200011 have dropped the plaintext secret columns: the earlier
# steps backfill from those columns and the drops guard on them. They create no object that relies
# on default privileges (issue_company_api_key has explicit grants).
# 20261231200025 (plain CREATE of the new get_gsc_aggregated signature) and 20261231200029 (unguarded ADD CONSTRAINT
# funnels_steps_valid) fail with "already exists" on a second run, as does 20261231200037 (plain CREATE of the new
# record_ai_usage signature); all three have explicit grants/revokes.
SKIP_REAPPLY=" 20261231200003 20261231200004 20261231200009 20261231200010 20261231200011 20261231200025 20261231200029 20261231200037 "

DB_URL="${DB_URL:-$("$REPO/scripts/mcp-test/start-stack.sh" env | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')}"
case "$DB_URL" in *127.0.0.1*|*localhost*) ;; *) echo "refusing non-local DB_URL: $DB_URL" >&2; exit 1;; esac

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/fixtures/other-apps-grants.sql"

for m in "$REPO"/supabase/migrations/*.sql; do
  name="$(basename "$m")"
  [[ "$SKIP_REAPPLY" == *" ${name:0:14} "* ]] && continue
  if [[ "${name:0:14}" > "$FIRST_MCP_MIGRATION" || "${name:0:14}" == "$FIRST_MCP_MIGRATION" ]]; then
    psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$m"
  fi
done

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/fixtures/mcp-synthetic.sql"
echo "fixtures applied"
