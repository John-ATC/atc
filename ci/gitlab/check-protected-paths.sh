#!/usr/bin/env bash
# Fail a merge request that changes an operator-protected path (.gitlab/CODEOWNERS) unless a
# commit on its branch approves that path's exact final content with the trailer
#   Operator-Approved-Path: <path> <blob sha at head, or "deleted">
# (#632). GitLab's own code-owner approval is a paid feature, and the operator and the agents
# share one account, so the trailer is a forcing step and an audit trail rather than a lock.
# Binding the content means an edit after approval needs a fresh approval.
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

base=${CI_MERGE_REQUEST_DIFF_BASE_SHA:?}
head=${CI_COMMIT_SHA:?}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Both sides' lists count: an MR must not unprotect a path in the same change that edits it.
for side in base head; do
  rev=${!side}
  : >"$tmp/owners-$side"
  if git cat-file -e "$rev:.gitlab/CODEOWNERS" 2>/dev/null; then git show "$rev:.gitlab/CODEOWNERS" >"$tmp/owners-$side"; fi
done
git ls-tree -r --name-only -z "$base" >"$tmp/base-files"
git ls-tree -r --name-only -z "$head" >"$tmp/head-files"
git diff --no-renames --name-only -z "$base...$head" >"$tmp/paths"
git log --format='%(trailers:key=Operator-Approved-Path,valueonly,separator=%x0a)' "$base..$head" >"$tmp/acks"
git ls-tree -r -z "$head" >"$tmp/head-blobs"
node -e '
  const fs=require("node:fs"), [baseOwners,headOwners,baseFiles,headFiles,paths,acks,headBlobs]=process.argv.slice(1).map(f=>fs.readFileSync(f,"utf8"));
  const inBase=new Set(baseFiles.split("\0").filter(Boolean)), inHead=new Set(headFiles.split("\0").filter(Boolean));
  // GitLab reads the first of CODEOWNERS, docs/CODEOWNERS, .gitlab/CODEOWNERS; a second list would change what it shows.
  for(const shadow of ["CODEOWNERS","docs/CODEOWNERS"]) if(inHead.has(shadow)) throw new Error(`${shadow} would shadow .gitlab/CODEOWNERS; keep one list`);
  const entries=text=>text.split(/\r?\n/).map(l=>l.replace(/(^|\s)#.*$/,"").trim()).filter(Boolean).map(l=>l.split(/\s+/)[0]);
  // Each list is checked against its own side: an entry naming no file (a directory without its
  // slash, a typo) would protect nothing, and a deletion or rename that left its entry behind
  // would wedge every later MR. Such a change must drop or update the entry in the same MR.
  const patterns=new Set();
  for(const [side,text,files] of [["base",baseOwners,inBase],["head",headOwners,inHead]]) for(const p of entries(text)){
    if(!/^\/[^*?[\]!\\]*[^/*?[\]!\\]$/.test(p)) throw new Error(`Unsupported CODEOWNERS pattern ${p}: list exact /path/to/file entries only`);
    if(!files.has(p.slice(1))) throw new Error(`CODEOWNERS entry ${p} names no file at the ${side} revision`);
    patterns.add(p);
  }
  if(!patterns.size) throw new Error("No protected paths found in .gitlab/CODEOWNERS on either side of the MR");
  const blob=new Map(headBlobs.split("\0").filter(Boolean).map(r=>{const [meta,file]=r.split("\t");return [file,meta.split(" ")[2]];}));
  const approved=new Set(acks.split("\n").map(s=>s.trim().replace(/\s+/g," ")).filter(Boolean));
  const changed=paths.split("\0").filter(Boolean);
  const protectedPaths=changed.filter(f=>patterns.has("/"+f));
  const missing=protectedPaths.filter(f=>!approved.has(`${f} ${blob.get(f)??"deleted"}`));
  if(missing.length){
    for(const f of missing) console.error(`ERROR: ${f} is operator-protected; once the operator approves this exact content, add the commit trailer "Operator-Approved-Path: ${f} ${blob.get(f)??"deleted"}".`);
    process.exit(1);
  }
  console.log(protectedPaths.length ? `Operator approval recorded for: ${protectedPaths.join(", ")}` : "No operator-protected paths changed.");
' "$tmp/owners-base" "$tmp/owners-head" "$tmp/base-files" "$tmp/head-files" "$tmp/paths" "$tmp/acks" "$tmp/head-blobs"
