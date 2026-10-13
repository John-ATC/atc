#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
ci/gitlab/require-vars.sh SUPABASE_PROD_DB_URL SUPABASE_RAG_PROD_DB_URL
export SUPABASE_DB_URL="$SUPABASE_PROD_DB_URL"
export SUPABASE_RAG_DB_URL="$SUPABASE_RAG_PROD_DB_URL"
mkdir -p ci-receipts
: > ci-receipts/prod-drift-status.tsv
overall=0
for check in rls:check grants:check check:ledger-objects:main; do
  status=0
  if pnpm "$check"; then status=0; else status=$?; overall=1; fi
  printf '%s\t%s\n' "$check" "$status" >> ci-receipts/prod-drift-status.tsv
done
cat ci-receipts/prod-drift-status.tsv
exit "$overall"
