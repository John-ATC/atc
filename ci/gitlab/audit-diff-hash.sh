#!/usr/bin/env bash
set -euo pipefail

base=${CI_MERGE_REQUEST_DIFF_BASE_SHA:-}
head=${CI_COMMIT_SHA:-}
if [[ ! "$base" =~ ^[0-9a-fA-F]{40}$ ]] || [[ ! "$head" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "ERROR: merge-request diff base and head must be full Git SHAs." >&2
  exit 1
fi

git diff --binary --full-index --no-ext-diff "$base...$head" | sha256sum | awk '{print $1}'
