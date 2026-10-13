#!/usr/bin/env bash
set -euo pipefail
mode=${1:-focused}
trust_mode=push
[[ "$mode" != "nightly" ]] || trust_mode=nightly
bash "$(dirname "${BASH_SOURCE[0]}")/assert-protected-integration-ref.sh" "$trust_mode"
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
case "$mode" in
  nightly) exec ci/gitlab/nightly-tests.sh ;;
  focused) ;;
  *) echo "ERROR: database-isolation mode must be focused or nightly." >&2; exit 1 ;;
esac
step() {
  local label=$1
  shift
  if [[ "${ATC_OWNED_ISOLATION:-}" == true ]]; then
    node ci/gitlab/isolation-step.mjs "$label" "$@"
  else
    "$@"
  fi
}

if [[ ${ATC_OWNED_ISOLATION+x} || ${ATC_OWNED_RUNTIME_RECEIPT+x} ]]; then
  step bindings-before node ci/gitlab/owned-isolation-bindings.mjs --assert
fi

ci/gitlab/require-vars.sh \
  CI_COMMIT_SHA ATC_SUPABASE_CLI_VERSION \
  SUPABASE_TEST_DB_URL SUPABASE_RAG_TEST_DB_URL \
  NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY \
  SUPABASE_SERVICE_ROLE_KEY APP_BASE_URL STRIPE_TEST_SECRET_KEY \
  STRIPE_WEBHOOK_SECRET

if [[ ! "$ATC_SUPABASE_CLI_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: ATC_SUPABASE_CLI_VERSION must be an exact version." >&2
  exit 1
fi

export SUPABASE_DB_URL="$SUPABASE_TEST_DB_URL"
export SUPABASE_RAG_DB_URL="$SUPABASE_RAG_TEST_DB_URL"
export STRIPE_SECRET_KEY="$STRIPE_TEST_SECRET_KEY"
export CROSS_TENANT_FIXTURES=true
step revision ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
step before-receipt ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
mkdir -p ci-receipts
rm -f ci-receipts/database.sha
export CRITICAL_DB_OUTPUT="$PWD/ci-receipts/isolation-preflight.env"
: > "$CRITICAL_DB_OUTPUT"
step critical-decisions pnpm tsx scripts/check-critical-rag-db.ts
if [[ "$(cat "$CRITICAL_DB_OUTPUT")" != $'run_main_rls=true\nrun_rag_scope=true' ]]; then
  echo "ERROR: both critical isolation decisions must explicitly authorize execution." >&2
  exit 1
fi
ci/gitlab/prepare-test-db.sh main
ci/gitlab/prepare-test-db.sh rag
if [[ "${ATC_OWNED_ISOLATION:-}" == true ]]; then
  step schema-reload node ci/gitlab/owned-isolation-bindings.mjs --reload
fi
if [[ "${ATC_OWNED_ISOLATION:-}" == true ]]; then
  node ci/gitlab/isolation-checks.mjs
else
  pnpm rls:check
  pnpm grants:check
  pnpm vitest run apps/main/test/integration/rls.test.ts
  pnpm vitest run apps/main/test/integration/stripe-webhook.test.ts
  pnpm -C apps/rag exec vitest run test/integration/retrieval-scope-isolation.test.ts
  pnpm vitest run tests/integration/scripts/check-ledger-objects-db.test.ts
  pnpm test:cross-tenant
fi

if [[ "${ATC_OWNED_ISOLATION:-}" == true ]]; then
  step bindings-after node ci/gitlab/owned-isolation-bindings.mjs --assert
fi

mkdir -p ci-receipts
printf '%s\n' "$CI_COMMIT_SHA" > ci-receipts/database.sha
