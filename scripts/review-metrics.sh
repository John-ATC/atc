#!/usr/bin/env bash
# Defect-escape report for a date range (#636): merges into dev, issues traced to a merged
# change, and how many each review layer should have caught. An issue is traced by two
# line-anchored lines in its body or any note (the last occurrence wins):
#   Introduced-by: !<merge request iid>     (or "none" when no merged change introduced it)
#   Should-have-caught: pipeline|d091-reviewer|pre-pr-reviewer|defect-reviewer|acceptance-verifier|none
# "none" means no check existed for it. Bug-labelled issues without the lines are listed
# as untraced; a near-miss spelling of either line fails the run; nothing is inferred.
#
# Usage: scripts/review-metrics.sh --since YYYY-MM-DD [--until YYYY-MM-DD]
set -euo pipefail

since="" until=$(date -u +%F)
while (( $# )); do
  case $1 in
    --since) since=${2:?}; shift 2 ;;
    --until) until=${2:?}; shift 2 ;;
    *) echo "usage: review-metrics.sh --since YYYY-MM-DD [--until YYYY-MM-DD]" >&2; exit 2 ;;
  esac
done
[[ $since =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && $until =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "ERROR: --since and --until take YYYY-MM-DD" >&2; exit 2; }
project=${REVIEW_METRICS_PROJECT:-harvieux-enterprises-group%2Fatc}
ref=${REVIEW_METRICS_REF:-origin/dev}

tip=$(git rev-parse --short "$ref")
merges=$(git rev-list --first-parent --merges --count --since="${since}T00:00:00Z" --until="${until}T23:59:59Z" "$ref")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
: >"$tmp/issues.ndjson"
page=1
while :; do
  glab api "projects/${project}/issues?scope=all&state=all&order_by=created_at&sort=asc&per_page=100&page=${page}&created_after=${since}T00:00:00Z&created_before=${until}T23:59:59Z" >"$tmp/page.json"
  count=$(node -e '
    const fs=require("node:fs"), p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
    if(!Array.isArray(p)) throw new Error("Invalid issues page");
    // An issue created mid-run can shift a page boundary; never count one twice.
    const seen=new Set(fs.readFileSync(process.argv[2],"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l).iid));
    for (const i of p) if (!seen.has(i.iid)) fs.appendFileSync(process.argv[2], JSON.stringify({iid:i.iid, labels:i.labels, body:i.description??""})+"\n");
    console.log(p.length);
  ' "$tmp/page.json" "$tmp/issues.ndjson")
  if (( count < 100 )); then break; fi
  page=$((page + 1))
done
while IFS= read -r iid; do
  : >"$tmp/notes-$iid.ndjson"
  npage=1
  while :; do
    glab api "projects/${project}/issues/${iid}/notes?per_page=100&sort=asc&page=${npage}" >"$tmp/npage.json"
    n=$(node -e 'const fs=require("node:fs"),p=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(!Array.isArray(p)) throw new Error("Invalid notes page"); fs.appendFileSync(process.argv[2],JSON.stringify(p)+"\n"); console.log(p.length)' "$tmp/npage.json" "$tmp/notes-$iid.ndjson")
    if (( n < 100 )); then break; fi
    npage=$((npage + 1))
  done
done < <(node -e 'for (const l of require("node:fs").readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean)) console.log(JSON.parse(l).iid)' "$tmp/issues.ndjson")
node -e '
  const fs=require("node:fs"), [file,dir,merges,since,until,tip]=process.argv.slice(1);
  const checks=["pipeline","d091-reviewer","pre-pr-reviewer","defect-reviewer","acceptance-verifier","none"];
  const per=Object.fromEntries(checks.map(c=>[c,0])), traced=[], untraced=[], malformed=[];
  for (const line of fs.readFileSync(file,"utf8").split("\n").filter(Boolean)) {
    const issue=JSON.parse(line);
    const notes=fs.readFileSync(`${dir}/notes-${issue.iid}.ndjson`,"utf8").split("\n").filter(Boolean).flatMap(l=>JSON.parse(l));
    const texts=[issue.body, ...notes.filter(n=>!n.system).map(n=>n.body??"")];
    const last=key=>{ let v; for (const t of texts) for (const l of t.split(/\r?\n/)) { const m=l.match(new RegExp(`^${key}: *(\\S+) *$`)); if (m) v=m[1]; } return v; };
    const by=last("Introduced-by"), caught=last("Should-have-caught");
    // A near-miss (bullet, bold, other case, trailing text) is malformed, never silently untraced.
    const nearMiss=texts.some(t=>t.split(/\r?\n/).some(l=>/^\W*(introduced-by|should-have-caught)\b/i.test(l) && !/^(Introduced-by|Should-have-caught): *\S+ *$/.test(l)));
    if (nearMiss) { malformed.push(issue.iid); continue; }
    if (by===undefined && caught===undefined) { if (issue.labels.includes("bug")) untraced.push(issue.iid); continue; }
    if (!/^(!\d+|none)$/.test(by??"") || !checks.includes(caught??"")) { malformed.push(issue.iid); continue; }
    if (by==="none") continue;
    traced.push(`#${issue.iid}<-${by}`); per[caught]++;
  }
  console.log(`window=${since}..${until} ref=${tip} merges=${merges} traced=${traced.length} ${checks.map(c=>`${c}=${per[c]}`).join(" ")}`);
  if (traced.length) console.log(`traced: ${traced.join(" ")}`);
  if (untraced.length) console.log(`untraced bugs: ${untraced.map(i=>"#"+i).join(" ")}`);
  if (malformed.length) { console.log(`malformed trace lines: ${malformed.map(i=>"#"+i).join(" ")}`); process.exit(1); }
' "$tmp/issues.ndjson" "$tmp" "$merges" "$since" "$until" "$tip"
