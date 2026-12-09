#!/usr/bin/env bash
# Fetch a pull request's comments in the page-per-line form ci/gitlab/check-audit-notes.mjs
# reads, keeping only comments from people who can already write to the repository.
# Usage: pr-notes.sh API_BASE OWNER/REPO PR_NUMBER OUT_FILE     (token in GH_TOKEN)
#
# The author filter is the part GitLab never needed: that project was private with one member,
# and this repository is public. It keeps a comment only from the owner or a collaborator, which
# on a user-owned repository are exactly the accounts that can push. So a visitor cannot post an
# audit marker or dismiss a finding on a pull request whose code is trusted. It does NOT make a
# stranger's pull request safe: that pull request brings its own copy of this script and of the
# workflow (docs/cicd/github-actions-port.md, "What the gate does not cover"). MEMBER is left
# out on purpose: in an organization it means membership, which can be read-only.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/../gitlab/assert-git-metadata.sh"

api=${1:?} repo=${2:?} number=${3:?} out=${4:?}
: "${GH_TOKEN:?}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
: >"$out"
page=1
while :; do
  curl --fail --silent --show-error \
    --header "Authorization: Bearer ${GH_TOKEN}" \
    --header "Accept: application/vnd.github+json" \
    --header "X-GitHub-Api-Version: 2022-11-28" \
    "${api}/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}" >"$tmp/page.json"
  count=$(node -e '
    const fs=require("node:fs"), page=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
    if(!Array.isArray(page)) throw new Error("Invalid GitHub comments page");
    const trusted=page.filter(c=>["OWNER","COLLABORATOR"].includes(c.author_association));
    fs.appendFileSync(process.argv[2],JSON.stringify(trusted)+"\n"); console.log(page.length);
  ' "$tmp/page.json" "$out")
  if (( count < 100 )); then break; fi
  page=$((page + 1))
done
