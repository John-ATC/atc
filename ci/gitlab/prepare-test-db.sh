#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
target=${1:?usage: prepare-test-db.sh main|rag}
case "$target" in
  main) database_url=${SUPABASE_DB_URL:?} ;;
  rag) database_url=${SUPABASE_RAG_DB_URL:?} ;;
  *) echo "ERROR: unknown test database target." >&2; exit 1 ;;
esac
evidence_helper="$PWD/ci/gitlab/isolation-step.mjs"
step() {
  local label=$1
  shift
  if [[ "${ATC_OWNED_ISOLATION:-}" == true ]]; then
    node "$evidence_helper" "$label" "$@"
  else
    "$@"
  fi
}
step "ledger-$target" pnpm tsx scripts/check-migration-ledger.ts "--target=$target"
CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$database_url" step "reset-$target" pnpm db:reset:ci -- "--target=$target"
cd "apps/$target"
step "migrate-$target" pnpm dlx "supabase@${ATC_SUPABASE_CLI_VERSION:?}" db push --include-all --db-url "$database_url"
