#!/usr/bin/env bash
# Records the e2e job's resource containment: usage: e2e-resource-bounds.sh baseline|final.
# The proof measures the owned runner's rootless daemon and the cgroup it shares with other
# jobs on the operator's machine. A GitHub-hosted runner is a single-use VM that nothing else
# shares and whose daemon is not rootless, so there the proof has nothing to measure (#664).
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
phase=${1:-}
if (( $# != 1 )) || [[ "$phase" != baseline && "$phase" != final ]]; then
  echo "ERROR: usage: e2e-resource-bounds.sh baseline|final" >&2
  exit 2
fi
# GITLAB_CI wins: a job that claims both hosts is measured. So is a self-hosted GitHub runner.
if [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITLAB_CI:-}" != true ]]; then
  echo "SKIP: $phase resource containment is not measured on a GitHub-hosted runner (single-use VM, no shared cgroup)."
  exit 0
fi
exec node "$(dirname "${BASH_SOURCE[0]}")/owned-resource-bounds.mjs" e2e "$phase"
