#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-protected-integration-ref.sh" nightly
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
ci/gitlab/require-vars.sh CI_COMMIT_SHA ATC_SUPABASE_CLI_VERSION
if [[ ! "$ATC_SUPABASE_CLI_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: ATC_SUPABASE_CLI_VERSION must be an exact version." >&2
  exit 1
fi
export SUPABASE_DB_URL=${SUPABASE_TEST_DB_URL:-}
export SUPABASE_RAG_DB_URL=${SUPABASE_RAG_TEST_DB_URL:-}
export STRIPE_SECRET_KEY=sk_test_ci-placeholder
export STRIPE_WEBHOOK_SECRET=whsec_ci-placeholder
export ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY_TEST:-}
export CROSS_TENANT_FIXTURES=true
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
mkdir -p ci-receipts
rm -f ci-receipts/database.sha
export CRITICAL_DB_OUTPUT="$PWD/ci-receipts/isolation-preflight.env"
: > "$CRITICAL_DB_OUTPUT"
: > ci-receipts/nightly-status.tsv
overall=0
run_stage() {
  local name=$1 status=0
  shift
  if "$@"; then status=0; else status=$?; overall=1; fi
  printf '%s\t%s\n' "$name" "$status" >> ci-receipts/nightly-status.tsv
  return "$status"
}
skip_stage() {
  printf '%s\tskipped:%s\n' "$1" "$2" >> ci-receipts/nightly-status.tsv
  overall=1
}
preflight_status=0
run_stage preflight pnpm tsx scripts/check-critical-rag-db.ts || preflight_status=$?
main_authorized=false
rag_authorized=false
if (( preflight_status <= 1 )); then
  case "$(cat "$CRITICAL_DB_OUTPUT")" in
    $'run_main_rls=true\nrun_rag_scope=true') main_authorized=true; rag_authorized=true ;;
    $'run_main_rls=true\nrun_rag_scope=false') main_authorized=true ;;
    $'run_main_rls=false\nrun_rag_scope=true') rag_authorized=true ;;
    $'run_main_rls=false\nrun_rag_scope=false') ;;
    *) skip_stage decisions invalid-output ;;
  esac
fi
main_prepared=false
rag_ready=false
if "$main_authorized"; then
  if run_stage main_preparation ci/gitlab/prepare-test-db.sh main; then
    main_prepared=true
    run_stage main_seed pnpm tsx scripts/seed-tier2-test.ts || :
  else skip_stage main_seed preparation-failed; fi
else
  skip_stage main_preparation preflight-not-authorized
  skip_stage main_seed preflight-not-authorized
fi
if "$rag_authorized"; then
  if run_stage rag_preparation ci/gitlab/prepare-test-db.sh rag; then rag_ready=true; fi
else
  skip_stage rag_preparation preflight-not-authorized
fi
if "$main_prepared" && "$rag_ready"; then
  run_stage rls pnpm rls:check || :
  run_stage grants pnpm grants:check || :
else
  skip_stage rls database-preparation-incomplete
  skip_stage grants database-preparation-incomplete
fi
if "$main_prepared"; then
  run_stage main_rls pnpm vitest run apps/main/test/integration/rls.test.ts || :
  run_stage main_stripe pnpm vitest run apps/main/test/integration/stripe-webhook.test.ts || :
  run_stage ledger_objects pnpm vitest run tests/integration/scripts/check-ledger-objects-db.test.ts || :
  run_stage cross_tenant pnpm test:cross-tenant || :
  run_stage main_suite pnpm vitest run --reporter=default --reporter=json --outputFile=vitest-report.json --no-file-parallelism || :
else
  for stage in main_rls main_stripe ledger_objects cross_tenant main_suite; do skip_stage "$stage" preparation-failed; done
fi
# RAG readiness depends on its own preflight and preparation, even after main fails.
if "$rag_ready"; then
  run_stage rag_isolation pnpm -C apps/rag exec vitest run test/integration/retrieval-scope-isolation.test.ts || :
  run_stage rag_suite pnpm --dir apps/rag run test --reporter=default --reporter=json --outputFile=rag-vitest-report.json --no-file-parallelism || :
else
  skip_stage rag_isolation preparation-failed
  skip_stage rag_suite preparation-failed
fi
cat ci-receipts/nightly-status.tsv
if (( overall != 0 )); then
  echo "ERROR: nightly execution contains failed or unassessed stages." >&2
  exit 1
fi
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
printf '%s\n' "$CI_COMMIT_SHA" > ci-receipts/database.sha
