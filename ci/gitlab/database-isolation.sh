#!/usr/bin/env bash
set -euo pipefail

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
mode=${1:-focused}
if [[ "$mode" != "focused" && "$mode" != "nightly" ]]; then
  echo "ERROR: database-isolation mode must be focused or nightly." >&2
  exit 1
fi

ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pnpm tsx scripts/check-critical-rag-db.ts
pnpm tsx scripts/check-migration-ledger.ts --target=main
pnpm tsx scripts/check-migration-ledger.ts --target=rag
CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$SUPABASE_TEST_DB_URL" \
  pnpm db:reset:ci -- --target=main
(
  cd apps/main
  pnpm dlx "supabase@${ATC_SUPABASE_CLI_VERSION}" db push --include-all --db-url "$SUPABASE_DB_URL"
)
CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$SUPABASE_RAG_TEST_DB_URL" \
  pnpm db:reset:ci -- --target=rag
(
  cd apps/rag
  pnpm dlx "supabase@${ATC_SUPABASE_CLI_VERSION}" db push --include-all --db-url "$SUPABASE_RAG_DB_URL"
)
pnpm rls:check
pnpm grants:check
pnpm vitest run apps/main/test/integration/rls.test.ts
pnpm vitest run apps/main/test/integration/stripe-webhook.test.ts
pnpm -C apps/rag exec vitest run test/integration/retrieval-scope-isolation.test.ts
pnpm vitest run tests/integration/scripts/check-ledger-objects-db.test.ts
pnpm test:cross-tenant

if [[ "$mode" == "nightly" ]]; then
  pnpm vitest run --reporter=default --reporter=json \
    --outputFile=vitest-report.json --no-file-parallelism
  pnpm --dir apps/rag run test -- --reporter=default --reporter=json \
    --outputFile=rag-vitest-report.json --no-file-parallelism
fi

mkdir -p ci-receipts
printf '%s\n' "$CI_COMMIT_SHA" > ci-receipts/database.sha
