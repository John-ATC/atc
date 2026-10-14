#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh INNGEST_API_KEY INNGEST_SERVE_URL
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
curl --fail --silent --show-error --request POST \
  https://api.inngest.com/v2/apps/atc-main/syncs \
  --header "Authorization: Bearer ${INNGEST_API_KEY}" \
  --header 'Content-Type: application/json' \
  --data "{\"url\":\"${INNGEST_SERVE_URL}\"}"
