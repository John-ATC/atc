#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  CI_API_V4_URL CI_PROJECT_ID CI_COMMIT_SHA CI_COMMIT_REF_NAME \
  CI_JOB_TOKEN SUPABASE_PROD_DB_URL ATC_SUPABASE_CLI_VERSION \
  ATC_VERCEL_CLI_VERSION VERCEL_TOKEN VERCEL_ORG_ID VERCEL_PROJECT_ID \
  VERCEL_RAG_PROJECT_ID PRODUCTION_HEALTH_URL RAG_PRODUCTION_HEALTH_URL \
  ANTHROPIC_API_KEY INNGEST_API_KEY INNGEST_SERVE_URL

if [[ ! "$CI_COMMIT_REF_NAME" =~ ^release/[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: production may run only from release/x.y.z." >&2
  exit 1
fi
for version_var in ATC_SUPABASE_CLI_VERSION ATC_VERCEL_CLI_VERSION; do
  if [[ ! "${!version_var}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "ERROR: $version_var must be an exact version." >&2
    exit 1
  fi
done
if [[ ! -f ci-receipts/staging.sha ]] || [[ "$(cat ci-receipts/staging.sha)" != "$CI_COMMIT_SHA" ]]; then
  echo "ERROR: production requires an exact-SHA staging acceptance receipt." >&2
  exit 1
fi

ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
(
  cd apps/main
  pnpm dlx "supabase@${ATC_SUPABASE_CLI_VERSION}" db push \
    --include-all --db-url "$SUPABASE_PROD_DB_URL"
)
pnpm tsx scripts/check-schema-drift.ts --target=main --db-url "$SUPABASE_PROD_DB_URL"
pnpm tsx scripts/check-models-live.ts

export VERCEL_PROJECT_ID
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pnpm dlx "vercel@${ATC_VERCEL_CLI_VERSION}" deploy \
  --target=production --yes --token="$VERCEL_TOKEN" \
  --meta gitlabDeployment=1 \
  --meta gitlabCommitRef="$CI_COMMIT_REF_NAME" \
  --meta gitlabCommitSha="$CI_COMMIT_SHA"
sleep 30
bash scripts/check-production-version.sh "$PRODUCTION_HEALTH_URL" "$CI_COMMIT_SHA" main

ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
VERCEL_PROJECT_ID="$VERCEL_RAG_PROJECT_ID" \
pnpm dlx "vercel@${ATC_VERCEL_CLI_VERSION}" deploy \
  --prod --yes --token="$VERCEL_TOKEN" \
  --build-env ENABLE_EXPERIMENTAL_COREPACK=1 \
  --meta gitlabDeployment=1 \
  --meta gitlabCommitRef="$CI_COMMIT_REF_NAME" \
  --meta gitlabCommitSha="$CI_COMMIT_SHA"
sleep 15
bash scripts/check-production-version.sh "$RAG_PRODUCTION_HEALTH_URL" "$CI_COMMIT_SHA" rag

ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
curl --fail --silent --show-error --request POST \
  https://api.inngest.com/v2/apps/atc-main/syncs \
  --header "Authorization: Bearer ${INNGEST_API_KEY}" \
  --header 'Content-Type: application/json' \
  --data "{\"url\":\"${INNGEST_SERVE_URL}\"}"

version=${CI_COMMIT_REF_NAME#release/}
tag="v${version}"
release_api="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/releases"
release_status=$(curl --silent --show-error --output release.json --write-out '%{http_code}' \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" "${release_api}/${tag}")
if [[ "$release_status" == "404" ]]; then
  ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
  curl --fail --silent --show-error --request POST \
    --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
    --data-urlencode "name=Release ${tag}" \
    --data-urlencode "tag_name=${tag}" \
    --data-urlencode "ref=${CI_COMMIT_SHA}" \
    --data-urlencode "description=Production release ${tag} from ${CI_COMMIT_REF_NAME} at ${CI_COMMIT_SHA}." \
    "$release_api" > release.json
elif [[ "$release_status" != "200" ]]; then
  echo "ERROR: GitLab release lookup returned HTTP ${release_status}." >&2
  exit 1
fi
RELEASE_JSON=$(cat release.json) EXPECTED_SHA="$CI_COMMIT_SHA" node <<'NODE'
const release = JSON.parse(process.env.RELEASE_JSON);
if (release.commit?.id !== process.env.EXPECTED_SHA) {
  console.error(`ERROR: release tag points at ${release.commit?.id ?? "unknown"}, expected ${process.env.EXPECTED_SHA}.`);
  process.exit(1);
}
NODE
