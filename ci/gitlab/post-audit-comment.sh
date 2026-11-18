#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

mode=post
case ${1:-} in --check) mode=check; shift ;; --dismiss) mode=dismiss; shift ;; esac
mr_url=${1:?usage: post-audit-comment.sh [--check] HTTPS_MR_URL [MARKER REPORT_FILE] | --dismiss HTTPS_MR_URL NOTE_ID FINDING REASON}
marker=${2:-}
report=${3:-}
if [[ "$mode" == post ]]; then
  case "$marker" in d091-audit:v1|prepr-audit:v1|defect-audit:v1) ;; *) echo 'ERROR: unsupported audit marker.' >&2; exit 1 ;; esac
  test -f "$report"
  # The gate reads must-fix from the marker, so it is derived here from the report's own
  # findings rather than typed by the auditor: the Status line must agree with the 🚨 count.
  must_fix=$(node -e '
    const lines=require("node:fs").readFileSync(process.argv[1],"utf8").split(/\r?\n/);
    const status=lines.filter(l=>l.startsWith("**Status**:"));
    const m=status.length===1 && status[0].match(/^\*\*Status\*\*: (?:clean\b|([1-9][0-9]*) must-fix\b)/);
    if(!m) throw new Error("Report needs exactly one standalone \"**Status**: clean | N must-fix\" line");
    if(lines.some(l=>l.includes("🚨") && !l.startsWith("- 🚨"))) throw new Error("Every 🚨 finding must be its own line starting \"- 🚨\"");
    if(lines.some(l=>/^<!-- (?:d091-audit|prepr-audit|defect-audit|audit-dismiss):v1 /.test(l))) throw new Error("A report must not contain an audit marker or dismissal line; quote it some other way");
    const declared=Number(m[1]??0), blockers=lines.filter(l=>l.startsWith("- 🚨")).length;
    if(declared!==blockers) throw new Error(`Status declares ${declared} must-fix but the report lists ${blockers} 🚨 findings`);
    console.log(blockers);
  ' "$report")
fi
if [[ "$mode" == dismiss ]]; then
  note_id=$marker
  finding=$report
  reason=${4:-}
  [[ "$note_id" =~ ^[1-9][0-9]*$ && "$finding" =~ ^[1-9][0-9]*$ ]] || { echo 'ERROR: dismissal needs a numeric note id and finding number.' >&2; exit 1; }
  # Same grammar the gate enforces: "pre-existing: … #N …" or "false positive: …", 10+ non-space characters.
  node -e '
    const r=process.argv[1], m=r.match(/^(pre-existing|false positive): (.*)$/);
    if(!m || m[2].replace(/\s/g,"").length<10 || (m[1]==="pre-existing" && !/#[1-9][0-9]*\b/.test(m[2])))
      throw new Error("Reason must be one line: \"pre-existing: <why>, tracked in #N\" or \"false positive: <why>\" (10+ characters after the prefix)");
  ' "$reason"
fi

identity=$(node -e '
  const u=new URL(process.argv[1]);
  const m=u.pathname.match(/^\/(.+)\/-\/merge_requests\/([1-9][0-9]*)$/);
  if(u.protocol!=="https:" || u.username || u.password || u.search || u.hash || !m) throw new Error("Expected explicit HTTPS GitLab MR URL");
  console.log([u.host,encodeURIComponent(m[1]),m[2]].join("\t"));
' "$mr_url")
IFS=$'\t' read -r host project iid <<<"$identity"
endpoint="projects/${project}/merge_requests/${iid}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# glab uses the operator's existing authentication. CI_JOB_TOKEN cannot post notes.
glab api --hostname "$host" "$endpoint" >"$tmp/mr.json"
refs=$(node -e '
  const m=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(String(m.iid)!==process.argv[2] || !/^[a-f0-9]{40}$/.test(m.sha??"") || m.diff_refs?.head_sha!==m.sha || !/^[a-f0-9]{40}$/.test(m.diff_refs?.base_sha??"")) throw new Error("MR does not have a complete current diff");
  console.log([m.diff_refs.base_sha,m.sha,m.source_branch].join("\t"));
' "$tmp/mr.json" "$iid")
IFS=$'\t' read -r base head branch <<<"$refs"
if [[ "$mode" == post ]] && { [[ $(git rev-parse HEAD) != "$head" ]] || [[ $(git branch --show-current) != "$branch" ]] || [[ -n $(git status --porcelain --untracked-files=normal) ]]; }; then
  echo 'ERROR: audit posting requires a clean checkout of the MR source branch and exact head.' >&2
  exit 1
fi
hash=$(CI_MERGE_REQUEST_DIFF_BASE_SHA="$base" CI_COMMIT_SHA="$head" ci/gitlab/audit-diff-hash.sh)
if [[ "$mode" == check ]]; then
  : >"$tmp/notes.ndjson"
  page=1
  while :; do
    glab api --hostname "$host" "${endpoint}/notes?per_page=100&page=${page}&sort=desc&order_by=created_at" >"$tmp/page.json"
    count=$(node -e '
      const fs=require("node:fs"), p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
      if(!Array.isArray(p)) throw new Error("Invalid notes page");
      fs.appendFileSync(process.argv[2],JSON.stringify(p)+"\n"); console.log(p.length);
    ' "$tmp/page.json" "$tmp/notes.ndjson")
    if (( count < 100 )); then break; fi
    page=$((page + 1))
  done
  node ci/gitlab/check-audit-notes.mjs "$tmp/notes.ndjson" "$hash" "$head"
  exit
fi
if [[ "$mode" == dismiss ]]; then
  # Only a must-fix finding of a marker bound to the CURRENT revision can be dismissed.
  glab api --hostname "$host" "${endpoint}/notes/${note_id}" >"$tmp/target.json"
  node -e '
    const [file,hash,head,k]=process.argv.slice(1), lines=String(JSON.parse(require("node:fs").readFileSync(file,"utf8")).body??"").split(/\r?\n/);
    // Only a first-line marker counts in the gate, so only such a note can be dismissed against.
    const m=(lines[0]??"").match(new RegExp(`^<!-- (?:d091|prepr|defect)-audit:v1 diff:${hash} head:${head} must-fix:([0-9]+) -->$`));
    if(!m) throw new Error("Note is not an audit marker for the current MR revision");
    if(Number(k)>Number(m[1])) throw new Error(`Note lists only ${m[1]} must-fix findings`);
  ' "$tmp/target.json" "$hash" "$head" "$finding"
  printf '<!-- audit-dismiss:v1 note:%s finding:%s -->\nReason: %s' "$note_id" "$finding" "$reason" >"$tmp/body"
else
  printf '<!-- %s diff:%s head:%s must-fix:%s -->\n' "$marker" "$hash" "$head" "$must_fix" >"$tmp/body"
  cat "$report" >>"$tmp/body"
fi
# GitLab removes terminal line feeds from notes; submit that form so readback stays exact.
node -e '
  const fs=require("node:fs"), body=fs.readFileSync(process.argv[1],"utf8").replace(/\n+$/, "");
  fs.writeFileSync(process.argv[1],body); console.log(JSON.stringify({body}));
' "$tmp/body" >"$tmp/payload.json"
# A push during an audit must not receive an attestation for another revision.
glab api --hostname "$host" "$endpoint" >"$tmp/current.json"
node -e '
  const m=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(m.sha!==process.argv[2] || m.diff_refs?.base_sha!==process.argv[3]) throw new Error("MR changed while preparing the audit note");
' "$tmp/current.json" "$head" "$base"
glab api --hostname "$host" --method POST "${endpoint}/notes" --header 'Content-Type: application/json' --input "$tmp/payload.json" >"$tmp/posted.json"
node -e '
  const fs=require("node:fs"), note=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
  if(!Number.isInteger(note.id) || note.body!==fs.readFileSync(process.argv[2],"utf8")) throw new Error("GitLab did not return the exact posted audit note");
  console.log(`Posted audit note ${note.id}.`);
' "$tmp/posted.json" "$tmp/body"
