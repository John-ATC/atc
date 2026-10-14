#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

# GitLab's before_script must source this file so every later child inherits it.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  echo "ERROR: comparison-base.sh must be sourced by before_script." >&2
  exit 1
fi

ci/gitlab/require-vars.sh CI_PIPELINE_SOURCE CI_DEFAULT_BRANCH
if [[ "$CI_PIPELINE_SOURCE" == merge_request_event ]]; then
  ci/gitlab/require-vars.sh CI_MERGE_REQUEST_TARGET_BRANCH_NAME CI_PROJECT_ID CI_MERGE_REQUEST_PROJECT_ID
  if [[ "$CI_PROJECT_ID" != "$CI_MERGE_REQUEST_PROJECT_ID" ]]; then
    echo "ERROR: run comparison guards in the merge request target project." >&2
    exit 1
  fi
  comparison_branch=$CI_MERGE_REQUEST_TARGET_BRANCH_NAME
else
  comparison_branch=$CI_DEFAULT_BRANCH
fi
if ! git check-ref-format "refs/heads/$comparison_branch" >/dev/null; then
  echo "ERROR: invalid comparison target branch." >&2
  exit 1
fi

# An explicit destination ref defeats stale/missing remote-tracking refs in fresh
# runner clones. Do not fall back to a cached base when the fetch fails.
if ! git fetch --no-tags --quiet origin "+refs/heads/$comparison_branch:refs/remotes/origin/$comparison_branch" 2>/dev/null; then
  echo "ERROR: comparison target fetch failed; cached refs cannot be used." >&2
  exit 1
fi
comparison_sha=$(git rev-parse --verify "refs/remotes/origin/$comparison_branch^{commit}")
git merge-base "$comparison_sha" HEAD >/dev/null
for comparison_key in POLICY_SNAPSHOT_BASE_REF MIGRATION_COLLISION_BASE_REF MEMORY_COLLISION_BASE_REF MIGRATION_LEDGER_BASE_REF; do
  if [[ -n "${!comparison_key:-}" && "${!comparison_key}" != "$comparison_sha" ]]; then
    echo "ERROR: $comparison_key conflicts with the fetched comparison target." >&2
    exit 1
  fi
  export "$comparison_key=$comparison_sha"
done
export ATC_COMPARISON_BASE_SHA=$comparison_sha
export ATC_COMPARISON_BASE_BRANCH=$comparison_branch
unset comparison_branch comparison_sha comparison_key
