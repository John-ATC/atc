#!/usr/bin/env bash
# Which audit markers a pull request needs, as the comma-separated list
# ci/gitlab/check-audit-notes.mjs takes. The gate (verify-audit-markers.sh) and the publisher's
# --check (post-audit-comment.sh) both run this one script, so --check cannot report a pass the
# gate will refuse (#767; the doc-only half of the same disagreement was #615 and #630).
# Usage: CI_MERGE_REQUEST_DIFF_BASE_SHA=<sha> CI_COMMIT_SHA=<sha> required-audits.sh
# The list is the only line on stdout; the risk triggers hit go to stderr for the reader.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/../gitlab/assert-git-metadata.sh"

base=${CI_MERGE_REQUEST_DIFF_BASE_SHA:-}
head=${CI_COMMIT_SHA:-}
if [[ ! "$base" =~ ^[0-9a-f]{40}$ ]] || [[ ! "$head" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: required-audits.sh needs the full base and head SHAs." >&2
  exit 1
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The classifier is cut out of the GitLab gate rather than copied, so "what is a document" has
# one definition (ci/gitlab/test-docs-only-classification.mjs polices that file).
git diff --no-renames --name-only -z "$base...$head" >"$tmp/paths"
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

# A pull request that hits a risk trigger also needs the defect review. The base revision's
# list judges it, so a branch cannot loosen the list that judges it; only the change that
# introduces the list has no base copy. The last line must be one of the two answers, so a
# script that printed nothing cannot read as "no trigger".
risk=ci/github/risk-triggers.mjs
if git cat-file -e "$base:$risk" 2>/dev/null; then
  git show "$base:$risk" >"$tmp/risk-triggers.mjs"
  risk="$tmp/risk-triggers.mjs"
fi
risk_out=$(node "$risk" "$base" "$head")
printf '%s\n' "$risk_out" >&2
case "${risk_out##*$'\n'}" in
  "risk-triggers: none") ;;
  "risk-triggers: hit") required="$required,defect-audit:v1" ;;
  *) echo "ERROR: the risk-trigger check gave no answer." >&2; exit 1 ;;
esac
printf '%s\n' "$required"
