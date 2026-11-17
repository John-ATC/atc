#!/usr/bin/env bash
# Post an audit agent's hash-bound marker note to an explicit GitLab MR, or
# check whether the MR's already-posted markers are still current.
#
# Usage:
#   scripts/post-audit-comment.sh [--gitlab] <https-mr-url> <marker-prefix> <report-file>
#   scripts/post-audit-comment.sh [--gitlab] --check <https-mr-url>
#   scripts/post-audit-comment.sh --dismiss <https-mr-url> <marker-note-id> <finding-number> "<reason>"
#
# Thin entry point over ci/gitlab/post-audit-comment.sh, which owns the MR-URL
# parsing, the clean-checkout/exact-head guard, and the posting recipe. The
# diff hash comes from ci/gitlab/audit-diff-hash.sh — the same script the
# audit_marker_gate (ci/gitlab/verify-audit-markers.sh) recomputes, so the
# producer and the gate cannot drift. The GitHub-era `gh` path was removed
# with the GitHub host (#568); `--gitlab` is accepted only so existing callers
# and docs keep working.
set -euo pipefail

if [[ ${1:-} == --gitlab ]]; then shift; fi
exec "$(dirname "${BASH_SOURCE[0]}")/../ci/gitlab/post-audit-comment.sh" "$@"
