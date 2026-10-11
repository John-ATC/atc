#!/usr/bin/env bash
set -euo pipefail

ci/gitlab/require-vars.sh \
  CI_API_V4_URL CI_PROJECT_ID CI_MERGE_REQUEST_IID \
  CI_MERGE_REQUEST_DIFF_BASE_SHA CI_COMMIT_SHA GITLAB_AUDIT_TOKEN

mr_url="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests/${CI_MERGE_REQUEST_IID}"
mr_json=$(curl --fail --silent --show-error \
  --header "PRIVATE-TOKEN: ${GITLAB_AUDIT_TOKEN}" "$mr_url")

author=$(printf '%s' "$mr_json" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    const v=JSON.parse(s); process.stdout.write(v.author?.username ?? "");
  });
')
case "$author" in
  dependabot|renovate-bot|gitlab-bot) exit 0 ;;
esac

changed=$(git diff --name-only "$CI_MERGE_REQUEST_DIFF_BASE_SHA...$CI_COMMIT_SHA")
non_doc=$(printf '%s\n' "$changed" | awk '
  /\.md$/ { next }
  /^docs\// { next }
  /^specs\// { next }
  NF { print; found=1; exit }
')
if [[ -z "$non_doc" ]]; then
  exit 0
fi

diff_hash=$(ci/gitlab/audit-diff-hash.sh)
notes=$(curl --fail --silent --show-error \
  --header "PRIVATE-TOKEN: ${GITLAB_AUDIT_TOKEN}" \
  "${mr_url}/notes?per_page=100&sort=desc&order_by=created_at")

NOTES_JSON="$notes" DIFF_HASH="$diff_hash" node <<'NODE'
const notes = JSON.parse(process.env.NOTES_JSON);
const hash = process.env.DIFF_HASH;
const required = ["d091-audit:v1", "prepr-audit:v1"];
const missing = required.filter(marker =>
  !notes.some(note => typeof note.body === "string" &&
    note.body.includes(`<!-- ${marker}`) && note.body.includes(`diff:${hash}`)),
);
if (missing.length) {
  console.error(`ERROR: missing exact-diff GitLab MR audit marker(s): ${missing.join(", ")}`);
  console.error(`Expected diff hash: ${hash}`);
  process.exit(1);
}
console.log(`Audit markers match MR diff ${hash}.`);
NODE
