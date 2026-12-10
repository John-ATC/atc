#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_root=$(cd -- "$script_dir/../.." && pwd -P)
cd "$repo_root"
bash "$script_dir/assert-git-metadata.sh"
verify_source() { (cd "$repo_root" && bash "$script_dir/verify-revision.sh" "${CI_COMMIT_SHA:-}"); }
verify_source
target=${1:?usage: prepare-test-db.sh main|rag}
case "$target" in
  main) database_url=${SUPABASE_DB_URL:?} ;;
  rag) database_url=${SUPABASE_RAG_DB_URL:?} ;;
  *) echo "ERROR: unknown test database target." >&2; exit 1 ;;
esac
# Before anything touches the database: the RAG database behind a TEST-named variable is the
# shared, live one (#685), so the URL itself decides, not the variable's name.
RESET_GUARD_DB_URL="$database_url" node "$script_dir/reset-target-guard.mjs" "$target"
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
verify_source
CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$database_url" step "reset-$target" pnpm db:reset:ci -- "--target=$target"
cd "apps/$target"
verify_source
# The CLI allows no fallback from TLS for a host it does not consider local, and rebuilds the URL
# without its parameters; the job's own disposable database (bound to docker:15432 by
# owned-isolation-bindings.mjs) serves no TLS, so only there the driver is told not to ask.
[[ "${ATC_OWNED_ISOLATION:-}" != true ]] || export PGSSLMODE=disable
step "migrate-$target" pnpm dlx "supabase@${ATC_SUPABASE_CLI_VERSION:?}" db push --include-all --db-url "$database_url"
