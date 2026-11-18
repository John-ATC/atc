#!/usr/bin/env bash
# Print how many review rounds an MR took (docs/runbooks/pr-workflow.md, "Review rounds").
# A round is a distinct audited diff: a fix commit changes the diff hash, while a rebase that
# leaves the effective diff alone changes only the head. heads >= rounds. Works on merged MRs.
#
# Usage: scripts/review-rounds.sh <https-mr-url>
set -euo pipefail

mr_url=${1:?usage: review-rounds.sh HTTPS_MR_URL}
identity=$(node -e '
  const u=new URL(process.argv[1]);
  const m=u.pathname.match(/^\/(.+)\/-\/merge_requests\/([1-9][0-9]*)$/);
  if(u.protocol!=="https:" || !m) throw new Error("Expected explicit HTTPS GitLab MR URL");
  console.log([u.host,encodeURIComponent(m[1]),m[2]].join("\t"));
' "$mr_url")
IFS=$'\t' read -r host project iid <<<"$identity"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
: >"$tmp/notes.ndjson"
page=1
while :; do
  glab api --hostname "$host" "projects/${project}/merge_requests/${iid}/notes?per_page=100&page=${page}" >"$tmp/page.json"
  count=$(node -e '
    const fs=require("node:fs"), p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
    if(!Array.isArray(p)) throw new Error("Invalid notes page");
    fs.appendFileSync(process.argv[2],JSON.stringify(p)+"\n"); console.log(p.length);
  ' "$tmp/page.json" "$tmp/notes.ndjson")
  if (( count < 100 )); then break; fi
  page=$((page + 1))
done
node -e '
  const notes=require("node:fs").readFileSync(process.argv[1],"utf8").trim().split("\n").filter(Boolean).flatMap(l=>JSON.parse(l));
  const diffs={"d091-audit:v1":new Set(),"prepr-audit:v1":new Set(),"defect-audit:v1":new Set()}, allDiffs=new Set(), heads=new Set();
  // Only the first line of a note carries its marker, as in the gate; a comment quoting one is not an audit.
  for (const n of notes) for (const line of String(n.body??"").split(/\r?\n/).slice(0, 1)) {
    const m=line.match(/^<!-- (d091-audit:v1|prepr-audit:v1|defect-audit:v1) diff:([a-f0-9]{64}) head:([a-f0-9]{40})\b/);
    if (m) { diffs[m[1]].add(m[2]); allDiffs.add(m[2]); heads.add(m[3]); }
  }
  console.log(`rounds=${allDiffs.size} heads=${heads.size} d091=${diffs["d091-audit:v1"].size} prepr=${diffs["prepr-audit:v1"].size} defect=${diffs["defect-audit:v1"].size}`);
' "$tmp/notes.ndjson"
