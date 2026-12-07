#!/usr/bin/env bash
# Applies the aliased other-apps fixture, re-applies the MCP-era migrations (so default privileges hit them) and
# seeds synthetic data. Local test stack only — refuses any non-local DB URL.
#
# DB_URL defaults to this task's own stack (scripts/mcp-test/start-stack.sh, project id cortiq-mcp-test), never the
# bare `supabase status`, which would answer for whichever stack is currently the CLI's default.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIRST_MCP_MIGRATION="20261224000000"

DB_URL="${DB_URL:-$("$REPO/scripts/mcp-test/start-stack.sh" env | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')}"
case "$DB_URL" in *127.0.0.1*|*localhost*) ;; *) echo "refusing non-local DB_URL: $DB_URL" >&2; exit 1;; esac

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/fixtures/other-apps-grants.sql"

for m in "$REPO"/supabase/migrations/*.sql; do
  name="$(basename "$m")"
  if [[ "${name:0:14}" > "$FIRST_MCP_MIGRATION" || "${name:0:14}" == "$FIRST_MCP_MIGRATION" ]]; then
    psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$m"
  fi
done

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$REPO/supabase/tests/fixtures/mcp-synthetic.sql"
echo "fixtures applied"
