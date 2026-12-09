#!/usr/bin/env bash
# Post an audit agent's hash-bound marker comment to an explicit pull request, or
# check whether the PR's already-posted markers are still current.
#
# Usage:
#   scripts/post-audit-comment.sh <https-pr-url> <marker-prefix> <report-file>
#   scripts/post-audit-comment.sh --check <https-pr-url>
#   scripts/post-audit-comment.sh --dismiss <https-pr-url> <marker-comment-id> <finding-number> "<reason>"
#
# Thin entry point. A github.com pull-request URL goes to ci/github/post-audit-comment.sh;
# any other URL goes to ci/gitlab/post-audit-comment.sh (the GitLab mirror's merge requests).
# Each publisher owns its URL parsing, the clean-checkout/exact-head guard and the posting
# recipe. Both take the diff hash from ci/gitlab/audit-diff-hash.sh, the script the
# audit_marker_gate recomputes, so the producer and the gate cannot drift. `--gitlab` is
# accepted and ignored so old callers keep working.
set -euo pipefail

if [[ ${1:-} == --gitlab ]]; then shift; fi
host=gitlab
for arg in "$@"; do
  if [[ $arg == https://github.com/* ]]; then host=github; fi
done
exec "$(dirname "${BASH_SOURCE[0]}")/../ci/$host/post-audit-comment.sh" "$@"
