#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  CI_COMMIT_SHA ATC_VERCEL_CLI_VERSION VERCEL_TOKEN VERCEL_ORG_ID \
  VERCEL_RAG_PROJECT_ID RAG_BETA_HEALTH_URL
if [[ ! "$ATC_VERCEL_CLI_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: ATC_VERCEL_CLI_VERSION must be an exact version." >&2
  exit 1
fi

export VERCEL_PROJECT_ID="$VERCEL_RAG_PROJECT_ID"
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pnpm dlx "vercel@${ATC_VERCEL_CLI_VERSION}" deploy \
  --yes --token="$VERCEL_TOKEN" \
  --build-env ENABLE_EXPERIMENTAL_COREPACK=1 \
  --meta gitlabDeployment=1 \
  --meta gitlabCommitRef="${CI_COMMIT_REF_NAME:-dev}" \
  --meta gitlabCommitSha="$CI_COMMIT_SHA"
sleep 15
bash scripts/check-production-version.sh "$RAG_BETA_HEALTH_URL" "$CI_COMMIT_SHA" rag
