#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh CI_PIPELINE_SOURCE CI_COMMIT_BRANCH CI_DEFAULT_BRANCH CI_COMMIT_SHA \
  CI_COMMIT_REF_PROTECTED CI_ENVIRONMENT_NAME SUPABASE_TEST_DB_URL SUPABASE_RAG_TEST_DB_URL
if [[ "$CI_PIPELINE_SOURCE" != push || "$CI_COMMIT_BRANCH" != "$CI_DEFAULT_BRANCH" || \
      "$CI_COMMIT_REF_PROTECTED" != true || "$CI_ENVIRONMENT_NAME" != monitoring/test-drift ]]; then
  echo "ERROR: TEST drift is restricted to protected default-branch pushes in monitoring/test-drift." >&2
  exit 1
fi
for forbidden in PROD_DB_URL SUPABASE_PROD_DB_URL SUPABASE_RAG_PROD_DB_URL; do
  if [[ -n "${!forbidden:-}" ]]; then
    echo "ERROR: a production database variable is present in the TEST drift scope." >&2
    exit 1
  fi
done
if [[ "$SUPABASE_TEST_DB_URL" == "$SUPABASE_RAG_TEST_DB_URL" ]]; then
  echo "ERROR: main and RAG TEST database targets must differ." >&2
  exit 1
fi
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
export SUPABASE_DB_URL=$SUPABASE_TEST_DB_URL
export SUPABASE_RAG_DB_URL=$SUPABASE_RAG_TEST_DB_URL
export RLS_ALLOW_NO_TARGETS=false GRANTS_ALLOW_NO_TARGETS=false
mkdir -p ci-receipts

# Both independent read-only checks must report even when the first finds drift.
rls_status=0
grants_status=0
pnpm rls:check || rls_status=$?
pnpm grants:check || grants_status=$?
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
printf '{"commit":"%s","target":"test","rls":%d,"grants":%d}\n' \
  "$CI_COMMIT_SHA" "$rls_status" "$grants_status" > ci-receipts/test-drift.json
if (( rls_status != 0 || grants_status != 0 )); then
  echo "ERROR: TEST snapshot/grants drift check failed; see ci-receipts/test-drift.json." >&2
  exit 1
fi
