#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

# RAG-only is a named request, never inferred from a missing URL: a main URL that silently went
# missing must fail this job, not shrink it. No main TEST database exists at present (#689).
targets=both
if [[ -n "${ATC_TEST_DRIFT_TARGETS+x}" ]]; then
  if [[ "$ATC_TEST_DRIFT_TARGETS" != rag ]]; then
    echo "ERROR: ATC_TEST_DRIFT_TARGETS may only be unset (both targets) or 'rag'." >&2
    exit 1
  fi
  targets=rag
fi
ci/gitlab/require-vars.sh CI_PIPELINE_SOURCE CI_COMMIT_BRANCH CI_DEFAULT_BRANCH CI_COMMIT_SHA \
  CI_COMMIT_REF_PROTECTED CI_ENVIRONMENT_NAME SUPABASE_RAG_TEST_DB_URL
if [[ "$targets" == both ]]; then
  ci/gitlab/require-vars.sh SUPABASE_TEST_DB_URL
elif [[ -n "${SUPABASE_TEST_DB_URL:-}" ]]; then
  echo "ERROR: RAG-only drift was requested but a main TEST database is configured; drop ATC_TEST_DRIFT_TARGETS so it is checked." >&2
  exit 1
fi
# A push, or the same check on a timer or by hand (#666): a change made directly in the database
# has no push to catch it.
if [[ ! "$CI_PIPELINE_SOURCE" =~ ^(push|schedule|web)$ || "$CI_COMMIT_BRANCH" != "$CI_DEFAULT_BRANCH" || \
      "$CI_COMMIT_REF_PROTECTED" != true || "$CI_ENVIRONMENT_NAME" != monitoring/test-drift ]]; then
  echo "ERROR: TEST drift is restricted to the protected default branch (push, schedule or manual run) in monitoring/test-drift." >&2
  exit 1
fi
for forbidden in PROD_DB_URL SUPABASE_PROD_DB_URL SUPABASE_RAG_PROD_DB_URL; do
  if [[ -n "${!forbidden:-}" ]]; then
    echo "ERROR: a production database variable is present in the TEST drift scope." >&2
    exit 1
  fi
done
if [[ "$targets" == both && "$SUPABASE_TEST_DB_URL" == "$SUPABASE_RAG_TEST_DB_URL" ]]; then
  echo "ERROR: main and RAG TEST database targets must differ." >&2
  exit 1
fi
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
if [[ "$targets" == rag ]]; then
  # An explicit target: with it, an unset RAG URL is "no target checked" and fails both checks.
  unset SUPABASE_DB_URL
  target_arg=--target=rag
  main_receipt='"main":"not-checked",'
  echo "NOTICE: the main-app database is NOT checked by this run; only the RAG target is compared. No main TEST database exists (#689)."
else
  export SUPABASE_DB_URL=$SUPABASE_TEST_DB_URL
  target_arg=
  main_receipt=
fi
export SUPABASE_RAG_DB_URL=$SUPABASE_RAG_TEST_DB_URL
export RLS_ALLOW_NO_TARGETS=false GRANTS_ALLOW_NO_TARGETS=false
mkdir -p ci-receipts

# Both independent read-only checks must report even when the first finds drift.
rls_status=0
grants_status=0
pnpm rls:check ${target_arg:+"$target_arg"} || rls_status=$?
pnpm grants:check ${target_arg:+"$target_arg"} || grants_status=$?
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
printf '{"commit":"%s","target":"test",%s"rls":%d,"grants":%d}\n' \
  "$CI_COMMIT_SHA" "$main_receipt" "$rls_status" "$grants_status" > ci-receipts/test-drift.json
if (( rls_status != 0 || grants_status != 0 )); then
  echo "ERROR: TEST snapshot/grants drift check failed; see ci-receipts/test-drift.json." >&2
  exit 1
fi
