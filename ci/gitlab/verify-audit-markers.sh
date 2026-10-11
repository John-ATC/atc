#!/usr/bin/env bash
set -euo pipefail

ci/gitlab/require-vars.sh \
  CI_API_V4_URL CI_PROJECT_ID CI_MERGE_REQUEST_IID \
  CI_MERGE_REQUEST_DIFF_BASE_SHA CI_COMMIT_SHA CI_JOB_TOKEN

mr_url="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests/${CI_MERGE_REQUEST_IID}"
mr_json=$(curl --fail --silent --show-error \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" "$mr_url")

author=$(printf '%s' "$mr_json" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    const v=JSON.parse(s);
    if(v.sha !== process.env.CI_COMMIT_SHA || v.diff_refs?.base_sha !== process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA) {
      console.error("ERROR: MR revision changed; run a pipeline for its current head/base."); process.exit(1);
    }
    process.stdout.write(v.author?.username ?? "");
  });
')
case "$author" in
  dependabot|renovate-bot|gitlab-bot) exit 0 ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git diff --name-only -z "$CI_MERGE_REQUEST_DIFF_BASE_SHA...$CI_COMMIT_SHA" >"$tmp/paths"
non_doc=$(node -e '
  const fs=require("node:fs");
  const paths=fs.readFileSync(process.argv[1],"utf8").split("\0").filter(Boolean);
  console.log(paths.some(p=>!p.endsWith(".md")&&!p.startsWith("docs/")&&!p.startsWith("specs/")) ? "yes" : "no");
' "$tmp/paths")
if [[ "$non_doc" == "no" ]]; then exit 0; fi

diff_hash=$(ci/gitlab/audit-diff-hash.sh)
: >"$tmp/notes.ndjson"
page=1
while :; do
  curl --fail --silent --show-error --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
    "${mr_url}/notes?per_page=100&page=${page}&sort=desc&order_by=created_at" >"$tmp/page.json"
  count=$(node -e '
    const fs=require("node:fs"), page=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
    if(!Array.isArray(page)) throw new Error("Invalid GitLab notes page");
    fs.appendFileSync(process.argv[2],JSON.stringify(page)+"\n"); console.log(page.length);
  ' "$tmp/page.json" "$tmp/notes.ndjson")
  if (( count < 100 )); then break; fi
  page=$((page + 1))
done
node ci/gitlab/check-audit-notes.mjs "$tmp/notes.ndjson" "$diff_hash" "$CI_COMMIT_SHA"
