#!/usr/bin/env bash
# The audit gate for a GitHub pull request: ci/gitlab/verify-audit-markers.sh with the host
# calls swapped. The protected-path check, the document classifier, the diff hash and the
# marker checker are the GitLab pipeline's own files, so the rules cannot drift between hosts.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/../gitlab/assert-git-metadata.sh"

ci/gitlab/require-vars.sh \
  GITHUB_API_URL GITHUB_REPOSITORY CI_MERGE_REQUEST_IID \
  CI_MERGE_REQUEST_DIFF_BASE_SHA CI_COMMIT_SHA GH_TOKEN

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --fail --silent --show-error \
  --header "Authorization: Bearer ${GH_TOKEN}" \
  --header "Accept: application/vnd.github+json" \
  --header "X-GitHub-Api-Version: 2022-11-28" \
  "${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/pulls/${CI_MERGE_REQUEST_IID}" >"$tmp/pr.json"
node -e '
  const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(v.head?.sha !== process.env.CI_COMMIT_SHA) {
    console.error("ERROR: pull request head changed; run the checks for its current head."); process.exit(1);
  }
' "$tmp/pr.json"

# The base revision's checker judges the pull request, so a branch cannot loosen the check that
# judges it. Only the change that introduces the checker has no base copy.
checker=ci/gitlab/check-protected-paths.sh
if git cat-file -e "$CI_MERGE_REQUEST_DIFF_BASE_SHA:$checker" 2>/dev/null; then
  mkdir "$tmp/base-checker"
  git show "$CI_MERGE_REQUEST_DIFF_BASE_SHA:$checker" >"$tmp/base-checker/check-protected-paths.sh"
  git show "$CI_MERGE_REQUEST_DIFF_BASE_SHA:ci/gitlab/assert-git-metadata.sh" >"$tmp/base-checker/assert-git-metadata.sh"
  checker="$tmp/base-checker/check-protected-paths.sh"
fi
protected_status=0
bash "$checker" || protected_status=$?

# Which audits this pull request needs: the document classifier and the risk-trigger list
# (#767). The publisher's --check runs the same script, so the two cannot disagree.
required=$(ci/github/required-audits.sh)

diff_hash=$(ci/gitlab/audit-diff-hash.sh)
ci/github/pr-notes.sh "$GITHUB_API_URL" "$GITHUB_REPOSITORY" "$CI_MERGE_REQUEST_IID" "$tmp/notes.ndjson"
node ci/gitlab/check-audit-notes.mjs "$tmp/notes.ndjson" "$diff_hash" "$CI_COMMIT_SHA" "$required"
exit "$protected_status"
