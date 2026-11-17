#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

ci/gitlab/require-vars.sh \
  CI_API_V4_URL CI_PROJECT_ID CI_MERGE_REQUEST_IID \
  CI_MERGE_REQUEST_DIFF_BASE_SHA CI_COMMIT_SHA CI_JOB_TOKEN

mr_url="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests/${CI_MERGE_REQUEST_IID}"
mr_json=$(curl --fail --silent --show-error \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" "$mr_url")

printf '%s' "$mr_json" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    const v=JSON.parse(s);
    if(v.sha !== process.env.CI_COMMIT_SHA || v.diff_refs?.base_sha !== process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA) {
      console.error("ERROR: MR revision changed; run a pipeline for its current head/base."); process.exit(1);
    }
  });
'

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Operator-protected paths (#632) are checked first but reported alongside the audit result.
# The base revision's checker judges the MR, so a branch cannot loosen the check that judges it
# (by mistake: a branch can still rewrite .gitlab-ci.yml, D-408). Only the MR that introduces
# the checker has no base copy, and it falls back to its own.
checker=ci/gitlab/check-protected-paths.sh
if git cat-file -e "$CI_MERGE_REQUEST_DIFF_BASE_SHA:$checker" 2>/dev/null; then
  mkdir "$tmp/base-checker"
  git show "$CI_MERGE_REQUEST_DIFF_BASE_SHA:$checker" >"$tmp/base-checker/check-protected-paths.sh"
  git show "$CI_MERGE_REQUEST_DIFF_BASE_SHA:ci/gitlab/assert-git-metadata.sh" >"$tmp/base-checker/assert-git-metadata.sh"
  checker="$tmp/base-checker/check-protected-paths.sh"
fi
protected_status=0
bash "$checker" || protected_status=$?
git diff --no-renames --name-only -z "$CI_MERGE_REQUEST_DIFF_BASE_SHA...$CI_COMMIT_SHA" >"$tmp/paths"
# Which audits an MR needs depends on what it changes, so "documentation" must mean what a
# file IS, not what it is named. Non-documents that hide behind doc-ish paths:
#   - apps/main/content/help/** is Markdown that ships to users (loaded at runtime).
#   - .claude/**, .agents/**, .codex/** are the agents' own instructions, including the
#     prompts of the reviewers this gate enforces.
#   - docs/ and specs/ also hold executables and assets; a prefix says nothing about content.
# Hence an ALLOWLIST of document extensions under those prefixes: an unknown or
# extensionless file is treated as code, because that failure direction is silent.
# Root CLAUDE.md and AGENTS.md stay documents deliberately — every change to them already
# requires the operator's explicit approval, which is a stronger gate than an audit.
# Deliberate residuals: the bare *.md clause is not directory-limited, so Markdown loaded at
# runtime from a NEW location must be added to CODE_TREES or it will read as a document.
# DOC_EXT admits html/css/svg under docs/ and specs/ — renderable, but nothing in CI runs
# them. Both residuals fail toward 'document', so they lose d091 only, never pre-pr review.
# Case-insensitivity is a convenience, not a safety property: without /i an uppercase
# document extension reads as code and gets MORE review, so it is deliberately untested.
non_doc=$(node -e '
  const fs=require("node:fs");
  const paths=fs.readFileSync(process.argv[1],"utf8").split("\0").filter(Boolean);
  const CODE_TREES=["apps/main/content/help/",".claude/",".agents/",".codex/"];
  const DOC_EXT=/\.(md|mdx|txt|rst|adoc|html?|css|pdf|png|jpe?g|gif|svg|webp|ico|diff|patch|csv)$/i;
  const isDoc=p=>
    !CODE_TREES.some(t=>p.startsWith(t)) &&
    (/\.md$/i.test(p) || ((p.startsWith("docs/")||p.startsWith("specs/")) && DOC_EXT.test(p)));
  // An EMPTY path list means the classifier saw nothing, not that it saw documents — which is
  // precisely the concealed-diff case test-git-metadata.mjs models. Fail closed: demand both.
  console.log(paths.length === 0 || paths.some(p=>!isDoc(p)) ? "yes" : "no");
' "$tmp/paths")

# Operator ruling 2026-10-18, narrowing D-133: a doc-only MR still needs pre-pr-reviewer.
# It checks convention drift, honesty-about-uncertainty and MEMORY-decision consistency,
# all of which bite on documentation — and this repo's docs steer every future session.
# d091-reviewer stays exempt: it reviews application anti-patterns, which a document has none of.
if [[ "$non_doc" == "no" ]]; then required="prepr-audit:v1"; else required="d091-audit:v1,prepr-audit:v1"; fi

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
node ci/gitlab/check-audit-notes.mjs "$tmp/notes.ndjson" "$diff_hash" "$CI_COMMIT_SHA" "$required"
exit "$protected_status"
