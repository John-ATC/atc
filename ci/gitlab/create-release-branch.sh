#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  RELEASE_VERSION CI_API_V4_URL CI_PROJECT_ID CI_DEFAULT_BRANCH GITLAB_RELEASE_TOKEN
if [[ ! "$RELEASE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: RELEASE_VERSION must be x.y.z." >&2
  exit 1
fi

ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
curl --fail --silent --show-error --request POST \
  --header "PRIVATE-TOKEN: ${GITLAB_RELEASE_TOKEN}" \
  --data-urlencode "branch=release/${RELEASE_VERSION}" \
  --data-urlencode "ref=${CI_DEFAULT_BRANCH}" \
  "${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/repository/branches" >/dev/null
