#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  CI_API_V4_URL CI_PROJECT_ID CI_COMMIT_SHA CI_COMMIT_REF_NAME \
  GITLAB_RELEASE_TOKEN SUPABASE_PROD_DB_URL ATC_SUPABASE_CLI_VERSION \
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
  --header "PRIVATE-TOKEN: ${GITLAB_RELEASE_TOKEN}" "${release_api}/${tag}")
if [[ "$release_status" == "404" ]]; then
  ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
  curl --fail --silent --show-error --request POST \
    --header "PRIVATE-TOKEN: ${GITLAB_RELEASE_TOKEN}" \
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

mr_api="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests"
mr_json=$(curl --fail --silent --show-error --get \
  --header "PRIVATE-TOKEN: ${GITLAB_RELEASE_TOKEN}" \
  --data-urlencode 'state=all' \
  --data-urlencode 'order_by=updated_at' \
  --data-urlencode 'sort=desc' \
  --data-urlencode "source_branch=${CI_COMMIT_REF_NAME}" \
  --data-urlencode 'target_branch=dev' \
  "$mr_api")
mr_record=$(printf '%s' "$mr_json" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    const v=JSON.parse(s); if(!Array.isArray(v)) process.exit(1);
    const mr=v[0];
    if(mr?.iid) process.stdout.write(String(mr.iid)+"\t"+mr.state+"\t"+(mr.sha ?? ""));
  });
')
mr_iid=""
mr_state=""
mr_sha=""
if [[ -n "$mr_record" ]]; then
  IFS=$'\t' read -r mr_iid mr_state mr_sha <<< "$mr_record"
fi
if [[ "$mr_state" == "merged" ]]; then
  if [[ "$mr_sha" != "$CI_COMMIT_SHA" ]]; then
    echo "ERROR: existing merged release MR points at ${mr_sha:-unknown}, expected $CI_COMMIT_SHA." >&2
    exit 1
  fi
  exit 0
fi
if [[ -z "$mr_iid" ]]; then
  ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
  mr_json=$(curl --fail --silent --show-error --request POST \
    --header "PRIVATE-TOKEN: ${GITLAB_RELEASE_TOKEN}" \
    --data-urlencode "source_branch=${CI_COMMIT_REF_NAME}" \
    --data-urlencode 'target_branch=dev' \
    --data-urlencode "title=chore: merge ${CI_COMMIT_REF_NAME} back to dev" \
    --data-urlencode 'description=Automated post-release merge.' \
    "$mr_api")
  mr_iid=$(printf '%s' "$mr_json" | node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      const v=JSON.parse(s); if(!Number.isInteger(v.iid)) process.exit(1);
      process.stdout.write(String(v.iid));
    });
  ')
fi
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
curl --fail --silent --show-error --request PUT \
  --header "PRIVATE-TOKEN: ${GITLAB_RELEASE_TOKEN}" \
  --data 'auto_merge=true' \
  --data 'should_remove_source_branch=false' \
  --data-urlencode "sha=${CI_COMMIT_SHA}" \
  "${mr_api}/${mr_iid}/merge" >/dev/null
