#!/usr/bin/env bash
set -euo pipefail

ci/gitlab/require-vars.sh INNGEST_API_KEY INNGEST_SERVE_URL
curl --fail --silent --show-error --request POST \
  https://api.inngest.com/v2/apps/atc-main/syncs \
  --header "Authorization: Bearer ${INNGEST_API_KEY}" \
  --header 'Content-Type: application/json' \
  --data "{\"url\":\"${INNGEST_SERVE_URL}\"}"
