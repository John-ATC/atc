#!/usr/bin/env bash
# The GitLab `before_script` for one job, as one step: `before.sh JOB [revision] [tools] [base]
# [bootstrap]`, in that fixed order whichever way they are listed. The Git metadata assertion
# always runs. `base` persists what comparison-base.sh exports, because a later step is a new
# shell and the guards fail closed without the fetched target SHA.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/../gitlab/assert-git-metadata.sh"

job=${1:?usage: ci/github/before.sh JOB [revision] [tools] [base] [bootstrap]}
shift
steps=" $* "
for step in "$@"; do
  case "$step" in revision|tools|base|bootstrap) ;; *) echo "ERROR: unknown before step: $step" >&2; exit 1 ;; esac
done
has() { [[ "$steps" == *" $1 "* ]]; }

if has revision; then ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:?}"; fi
if has tools; then ci/gitlab/install-tools.sh "$job"; fi
if has base; then
  # shellcheck source=ci/gitlab/comparison-base.sh
  . ci/gitlab/comparison-base.sh
  for key in POLICY_SNAPSHOT_BASE_REF MIGRATION_COLLISION_BASE_REF MEMORY_COLLISION_BASE_REF MIGRATION_LEDGER_BASE_REF ATC_COMPARISON_BASE_SHA ATC_COMPARISON_BASE_BRANCH; do
    printf '%s=%s\n' "$key" "${!key:?}" >>"${GITHUB_ENV:?}"
  done
fi
if has bootstrap; then ci/gitlab/bootstrap.sh; fi
