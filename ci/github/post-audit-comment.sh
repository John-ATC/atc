#!/usr/bin/env bash
# Post an audit agent's hash-bound marker comment to an explicit GitHub pull request, check
# whether the posted markers are still current, or dismiss a must-fix finding. The GitHub
# counterpart of ci/gitlab/post-audit-comment.sh: same report grammar, same diff hash
# (ci/gitlab/audit-diff-hash.sh) and same checker (ci/gitlab/check-audit-notes.mjs), so what the
# publisher writes is what ci/github/verify-audit-markers.sh accepts.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/../gitlab/assert-git-metadata.sh"

mode=post
case ${1:-} in --check) mode=check; shift ;; --dismiss) mode=dismiss; shift ;; esac
pr_url=${1:?usage: post-audit-comment.sh [--check] HTTPS_PR_URL [MARKER REPORT_FILE] | --dismiss HTTPS_PR_URL COMMENT_ID FINDING REASON}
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
  const m=u.pathname.match(/^\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/pull\/([1-9][0-9]*)$/);
  if(u.protocol!=="https:" || u.host!=="github.com" || u.username || u.password || u.search || u.hash || !m) throw new Error("Expected explicit HTTPS GitHub pull request URL");
  console.log([m[1],m[2]].join("\t"));
' "$pr_url")
IFS=$'\t' read -r repo number <<<"$identity"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# gh uses the operator's existing authentication; the workflow token cannot post as the owner.
gh api "repos/${repo}/pulls/${number}" >"$tmp/pr.json"
refs=$(node -e '
  const p=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(String(p.number)!==process.argv[2] || p.state!=="open" || !/^[a-f0-9]{40}$/.test(p.head?.sha??"") || !p.head?.ref || !p.base?.ref) throw new Error("Pull request is not open with a complete head and base");
  console.log([p.head.sha,p.head.ref,p.base.ref].join("\t"));
' "$tmp/pr.json" "$number")
IFS=$'\t' read -r head branch target <<<"$refs"
if [[ "$mode" == post ]] && { [[ $(git rev-parse HEAD) != "$head" ]] || [[ $(git branch --show-current) != "$branch" ]] || [[ -n $(git status --porcelain --untracked-files=normal) ]]; }; then
  echo 'ERROR: audit posting requires a clean checkout of the pull request branch and exact head.' >&2
  exit 1
fi
git check-ref-format "refs/heads/$target" >/dev/null
# The base is the merge base with the target's current tip, fetched from the pull request's own
# repository by URL so a stale or differently-named local remote cannot change it. The gate
# (ci/github/env.sh) derives it the same way.
git fetch --no-tags --quiet "https://github.com/${repo}.git" "+refs/heads/$target:refs/atc-audit/target"
base=$(git merge-base refs/atc-audit/target "$head")
git update-ref -d refs/atc-audit/target
hash=$(CI_MERGE_REQUEST_DIFF_BASE_SHA="$base" CI_COMMIT_SHA="$head" ci/gitlab/audit-diff-hash.sh)
if [[ "$mode" == check ]]; then
  GH_TOKEN=$(gh auth token) ci/github/pr-notes.sh https://api.github.com "$repo" "$number" "$tmp/notes.ndjson"
  # The same list the gate requires, from the same script, so a pass here is a pass there.
  required=$(CI_MERGE_REQUEST_DIFF_BASE_SHA="$base" CI_COMMIT_SHA="$head" ci/github/required-audits.sh)
  node ci/gitlab/check-audit-notes.mjs "$tmp/notes.ndjson" "$hash" "$head" "$required"
  exit
fi
if [[ "$mode" == dismiss ]]; then
  # Only a must-fix finding of a marker bound to the CURRENT revision can be dismissed.
  gh api "repos/${repo}/issues/comments/${note_id}" >"$tmp/target.json"
  node -e '
    const [file,hash,head,k,number]=process.argv.slice(1), c=JSON.parse(require("node:fs").readFileSync(file,"utf8")), lines=String(c.body??"").split(/\r?\n/);
    if(!String(c.issue_url??"").endsWith(`/issues/${number}`)) throw new Error("Comment belongs to another pull request");
    // Only a first-line marker counts in the gate, so only such a comment can be dismissed against.
    const m=(lines[0]??"").match(new RegExp(`^<!-- (?:d091|prepr|defect)-audit:v1 diff:${hash} head:${head} must-fix:([0-9]+) -->$`));
    if(!m) throw new Error("Comment is not an audit marker for the current pull request revision");
    if(Number(k)>Number(m[1])) throw new Error(`Comment lists only ${m[1]} must-fix findings`);
  ' "$tmp/target.json" "$hash" "$head" "$finding" "$number"
  printf '<!-- audit-dismiss:v1 note:%s finding:%s -->\nReason: %s' "$note_id" "$finding" "$reason" >"$tmp/body"
else
  printf '<!-- %s diff:%s head:%s must-fix:%s -->\n' "$marker" "$hash" "$head" "$must_fix" >"$tmp/body"
  cat "$report" >>"$tmp/body"
fi
# Submit the body without terminal line feeds, and with LF only, so readback stays exact.
node -e '
  const fs=require("node:fs"), body=fs.readFileSync(process.argv[1],"utf8").replace(/\r\n/g,"\n").replace(/\n+$/, "");
  fs.writeFileSync(process.argv[1],body); console.log(JSON.stringify({body}));
' "$tmp/body" >"$tmp/payload.json"
# A push during an audit must not receive an attestation for another revision.
gh api "repos/${repo}/pulls/${number}" >"$tmp/current.json"
node -e '
  const p=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(p.head?.sha!==process.argv[2] || p.state!=="open") throw new Error("Pull request changed while preparing the audit comment");
' "$tmp/current.json" "$head"
gh api --method POST "repos/${repo}/issues/${number}/comments" --input "$tmp/payload.json" >"$tmp/posted.json"
node -e '
  const fs=require("node:fs"), c=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
  if(!Number.isInteger(c.id) || c.body!==fs.readFileSync(process.argv[2],"utf8")) throw new Error("GitHub did not return the exact posted audit comment");
  if(!["OWNER","COLLABORATOR"].includes(c.author_association)) throw new Error(`Posted as ${c.author_association}: the gate counts comments only from the repository owner or a collaborator`);
  console.log(`Posted audit comment ${c.id}.`);
' "$tmp/posted.json" "$tmp/body"
