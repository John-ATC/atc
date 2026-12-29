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

# The classifier is cut out of the GitLab gate rather than copied, so "what is a document" has
# one definition (ci/gitlab/test-docs-only-classification.mjs polices that file).
git diff --no-renames --name-only -z "$CI_MERGE_REQUEST_DIFF_BASE_SHA...$CI_COMMIT_SHA" >"$tmp/paths"
node -e '
  const fs=require("node:fs"), shell=fs.readFileSync("ci/gitlab/verify-audit-markers.sh","utf8");
  const m=shell.match(/non_doc=\$\(node -e \x27\n([\s\S]*?)\n\x27 "\$tmp\/paths"\)/);
  if(!m) throw new Error("Could not locate the document classifier in ci/gitlab/verify-audit-markers.sh");
  fs.writeFileSync(process.argv[1], m[1]);
' "$tmp/classifier.js"
# Run through -e, as the GitLab gate does: the snippet reads its path list from argv[1].
non_doc=$(node -e "$(cat "$tmp/classifier.js")" "$tmp/paths")
case "$non_doc" in
  no) required="prepr-audit:v1" ;;
  yes) required="d091-audit:v1,prepr-audit:v1" ;;
  *) echo "ERROR: document classifier returned neither yes nor no." >&2; exit 1 ;;
esac

# A pull request that hits a risk trigger also needs the defect review (#767). The base
# revision's list judges it, as with the protected paths; only the change that introduces the
# list has no base copy. The last line must be one of the two answers, so a script that printed
# nothing cannot read as "no trigger".
risk=ci/github/risk-triggers.mjs
if git cat-file -e "$CI_MERGE_REQUEST_DIFF_BASE_SHA:$risk" 2>/dev/null; then
  git show "$CI_MERGE_REQUEST_DIFF_BASE_SHA:$risk" >"$tmp/risk-triggers.mjs"
  risk="$tmp/risk-triggers.mjs"
fi
risk_out=$(node "$risk" "$CI_MERGE_REQUEST_DIFF_BASE_SHA" "$CI_COMMIT_SHA")
printf '%s\n' "$risk_out"
case "${risk_out##*$'\n'}" in
  "risk-triggers: none") ;;
  "risk-triggers: hit") required="$required,defect-audit:v1" ;;
  *) echo "ERROR: the risk-trigger check gave no answer." >&2; exit 1 ;;
esac

diff_hash=$(ci/gitlab/audit-diff-hash.sh)
ci/github/pr-notes.sh "$GITHUB_API_URL" "$GITHUB_REPOSITORY" "$CI_MERGE_REQUEST_IID" "$tmp/notes.ndjson"
node ci/gitlab/check-audit-notes.mjs "$tmp/notes.ndjson" "$diff_hash" "$CI_COMMIT_SHA" "$required"
exit "$protected_status"
