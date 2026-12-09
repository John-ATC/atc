#!/usr/bin/env bash
# Publishes the CI_* names the shared ci/gitlab helpers read, derived from the GitHub Actions
# context, so one set of helpers serves both hosts while the GitLab pipeline still exists.
# Run once per job, after checkout: later steps inherit the values through GITHUB_ENV.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/../gitlab/assert-git-metadata.sh"

job=${1:?usage: ci/github/env.sh JOB_NAME}
: "${GITHUB_ENV:?}" "${GITHUB_EVENT_NAME:?}" "${GITHUB_SHA:?}" "${GITHUB_REPOSITORY_ID:?}" "${ATC_DEFAULT_BRANCH:?}"

emit() { printf '%s=%s\n' "$1" "$2" >>"$GITHUB_ENV"; }
full_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]] || { echo "ERROR: $2 is not a full Git SHA." >&2; exit 1; }; }

case "$GITHUB_EVENT_NAME" in
  pull_request) source=merge_request_event ;;
  push) source=push ;;
  # No workflow uses the next two yet (stages 3 and 4, #665 and #666); mapped now so the whole
  # table is reviewed in one place.
  schedule) source=schedule ;;
  workflow_dispatch) source=web ;;
  *) echo "ERROR: unreviewed GitHub event: $GITHUB_EVENT_NAME" >&2; exit 1 ;;
esac

emit CI_PIPELINE_SOURCE "$source"
emit CI_JOB_NAME "$job"
# Per job: the owned-isolation and e2e helpers name containers and bind receipts with it, so two
# jobs of one run must never share a value. The check run's id is unique to this job attempt.
[[ "${ATC_CHECK_RUN_ID:-}" =~ ^[1-9][0-9]{0,19}$ ]] || { echo "ERROR: the job's check run id is missing." >&2; exit 1; }
emit CI_JOB_ID "$ATC_CHECK_RUN_ID"
emit CI_DEFAULT_BRANCH "$ATC_DEFAULT_BRANCH"
emit CI_PROJECT_ID "$GITHUB_REPOSITORY_ID"
emit CI_PROJECT_PATH "${GITHUB_REPOSITORY:?}"
emit CI_PROJECT_DIR "${GITHUB_WORKSPACE:?}"
emit CI_SERVER_URL "${GITHUB_SERVER_URL:?}"
emit CI_PROJECT_URL "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
emit PNPM_STORE_DIR "$GITHUB_WORKSPACE/.pnpm-store"

if [[ "$source" == merge_request_event ]]; then
  # GITHUB_SHA is GitHub's synthetic merge commit on this event; the helpers bind to the
  # pull request's own head, which is also what the workflow checks out.
  head=${ATC_PR_HEAD_SHA:?}
  full_sha "$head" "pull request head"
  [[ "${ATC_PR_NUMBER:-}" =~ ^[1-9][0-9]*$ ]] || { echo "ERROR: pull request number is missing." >&2; exit 1; }
  target=${GITHUB_BASE_REF:?}
  git check-ref-format "refs/heads/$target" >/dev/null || { echo "ERROR: invalid pull request target branch." >&2; exit 1; }
  # The diff base is the merge base with the target's CURRENT tip, fetched here rather than
  # read from the event: the event's base SHA goes stale as the target moves, the merge base
  # does not, and the audit publisher (ci/github/post-audit-comment.sh) derives it the same way.
  if ! git fetch --no-tags --quiet origin "+refs/heads/$target:refs/remotes/origin/$target" 2>/dev/null; then
    echo "ERROR: pull request target fetch failed; cached refs cannot be used." >&2
    exit 1
  fi
  base=$(git merge-base "refs/remotes/origin/$target" "$head")
  full_sha "$base" "pull request merge base"
  emit CI_COMMIT_SHA "$head"
  emit CI_COMMIT_REF_NAME "${GITHUB_HEAD_REF:?}"
  emit CI_COMMIT_REF_PROTECTED false
  emit CI_MERGE_REQUEST_IID "$ATC_PR_NUMBER"
  emit CI_MERGE_REQUEST_TARGET_BRANCH_NAME "$target"
  emit CI_MERGE_REQUEST_DIFF_BASE_SHA "$base"
  # A pull_request workflow always runs in the target repository, forks included.
  emit CI_MERGE_REQUEST_PROJECT_ID "$GITHUB_REPOSITORY_ID"
else
  full_sha "$GITHUB_SHA" "GITHUB_SHA"
  [[ "${GITHUB_REF_TYPE:-}" == branch ]] || { echo "ERROR: only branch refs are reviewed for this event." >&2; exit 1; }
  emit CI_COMMIT_SHA "$GITHUB_SHA"
  emit CI_COMMIT_BRANCH "${GITHUB_REF_NAME:?}"
  emit CI_COMMIT_REF_NAME "$GITHUB_REF_NAME"
  if [[ "${GITHUB_REF_PROTECTED:-}" == true ]]; then emit CI_COMMIT_REF_PROTECTED true; else emit CI_COMMIT_REF_PROTECTED false; fi
fi
printf 'OK: mapped the %s event for job %s.\n' "$GITHUB_EVENT_NAME" "$job"
