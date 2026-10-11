#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-audit-consumer-"));
const repo = path.join(temp, "repo");
const bin = path.join(temp, "bin");
mkdirSync(repo); mkdirSync(bin); mkdirSync(path.join(repo, "ci/gitlab"), { recursive: true });
mkdirSync(path.join(repo, "scripts"));
for (const file of ["assert-git-metadata.sh", "post-audit-comment.sh", "require-vars.sh", "audit-diff-hash.sh", "verify-audit-markers.sh", "check-audit-notes.mjs"]) {
  cpSync(path.join(root, "ci/gitlab", file), path.join(repo, "ci/gitlab", file));
}
cpSync(path.join(root, "scripts/post-audit-comment.sh"), path.join(repo, "scripts/post-audit-comment.sh"));
let env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FIXTURE_DIR: temp };
function run(command, args, ok = true) {
  const result = spawnSync(command, args, { cwd: repo, env, encoding: "utf8", maxBuffer: 2_000_000 });
  assert.equal(result.status === 0, ok, `${command} ${args.join(" ")}: ${result.status}\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}
try {
  run("git", ["init", "-b", "feature/audit"]);
  run("git", ["config", "user.email", "audit-fixture@example.invalid"]);
  run("git", ["config", "user.name", "Audit Fixture"]);
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Fixture base"]);
  const base = run("git", ["rev-parse", "HEAD"]);
  mkdirSync(path.join(repo, "source"));
  for (let i = 0; i < 8000; i++) writeFileSync(path.join(repo, "source", `file-${String(i).padStart(5, "0")}.ts`), `export const n = ${i};\n`);
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Large audited change"]);
  const head = run("git", ["rev-parse", "HEAD"]);
  const mr = { iid: 7, sha: head, source_branch: "feature/audit", diff_refs: { base_sha: base, head_sha: head }, author: { username: "reviewer" } };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify(mr));
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(Array.from({ length: 100 }, (_, id) => ({ id, body: `Discussion ${id}` }))));
  writeFileSync(path.join(temp, "report"), "Independent audit passed.\n");
  const adapter = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2),dir=process.env.FIXTURE_DIR;
const endpoint=args.find(a=>a.includes('/merge_requests/'))||'';
const notesFile=path.join(dir,'notes.json');
let value;
if(args.includes('POST')){
 if(path.basename(process.argv[1])!=='glab') process.exit(19);
 const jsonHeader=args.some((arg,index)=>arg==='--header' && args[index+1]==='Content-Type: application/json');
 fs.appendFileSync(path.join(dir,'post-attempts'),JSON.stringify({jsonHeader})+'\\n');
 if(!jsonHeader) process.exit(15);
 const input=args[args.indexOf('--input')+1],body=JSON.parse(fs.readFileSync(input)).body;
 const notes=JSON.parse(fs.readFileSync(notesFile)); value={id:notes.length+1,body}; notes.push(value); fs.writeFileSync(notesFile,JSON.stringify(notes));
}else if(endpoint.includes('/notes?')){
 const page=Number(endpoint.match(/[?&]page=(\\d+)/)?.[1]);
 if(!page) process.exit(20);
 const notes=JSON.parse(fs.readFileSync(notesFile)); value=notes.slice((page-1)*100,page*100);
 fs.appendFileSync(path.join(dir,'pages'),String(page)+'\\n');
}else value=JSON.parse(fs.readFileSync(path.join(dir,'mr.json')));
process.stdout.write(JSON.stringify(value));
`;
  for (const tool of ["glab", "curl"]) writeFileSync(path.join(bin, tool), adapter, { mode: 0o755 });
  env = { ...env, CI_API_V4_URL: "https://gitlab.example.invalid/api/v4", CI_PROJECT_ID: "91", CI_MERGE_REQUEST_IID: "7", CI_JOB_TOKEN: "fixture-read-token", CI_COMMIT_SHA: head, CI_MERGE_REQUEST_DIFF_BASE_SHA: base };
  const url = "https://gitlab.example.invalid/team/atc/-/merge_requests/7";
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")]);
  const goodNotes = readFileSync(path.join(temp, "notes.json"), "utf8");
  const publisher = path.join(repo, "ci/gitlab/post-audit-comment.sh");
  const originalPublisher = readFileSync(publisher, "utf8");
  assert.match(originalPublisher, /--header 'Content-Type: application\/json'/);
  writeFileSync(publisher, originalPublisher.replace(" --header 'Content-Type: application/json'", ""));
  // Commit the mutation in this disposable fixture so cleanliness cannot mask transport failure.
  run("git", ["add", "ci/gitlab/post-audit-comment.sh"]);
  run("git", ["commit", "-qm", "Fixture missing JSON request header"]);
  const headerlessHead = run("git", ["rev-parse", "HEAD"]);
  env = { ...env, CI_COMMIT_SHA: headerlessHead };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: headerlessHead, diff_refs: { base_sha: base, head_sha: headerlessHead } }));
  const attemptsBefore = readFileSync(path.join(temp, "post-attempts"), "utf8").trim().split("\n").length;
  const headerlessResult = spawnSync("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")], { cwd: repo, env, encoding: "utf8" });
  assert.equal(headerlessResult.status, 15, `Expected actual request-header rejection: ${headerlessResult.stderr}`);
  const attemptsAfter = readFileSync(path.join(temp, "post-attempts"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(attemptsAfter.length, attemptsBefore + 1, "The headerless falsifier must reach exactly one POST.");
  assert.equal(attemptsAfter.at(-1).jsonHeader, false);
  assert.equal(readFileSync(path.join(temp, "notes.json"), "utf8"), goodNotes, "A rejected JSON request must create no note.");
  run("git", ["reset", "--hard", head]);
  env = { ...env, CI_COMMIT_SHA: head };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify(mr));
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  assert.match(readFileSync(path.join(temp, "pages"), "utf8"), /2\n/);
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", "--check", url]);
  const hash = run("bash", ["ci/gitlab/audit-diff-hash.sh"]);
  assert.match(goodNotes, new RegExp(`diff:${hash} head:${head}`));
  for (const bad of [
    JSON.parse(goodNotes).slice(0, 101),
    JSON.parse(goodNotes.replaceAll(hash, "0".repeat(64))),
    JSON.parse(goodNotes.replaceAll(`head:${head}`, `head:${base}`)),
    JSON.parse(goodNotes).map(note => ({ ...note, body: note.body.replaceAll(` diff:${hash}`, ` -->\n diff:${hash}`) })),
  ]) {
    writeFileSync(path.join(temp, "notes.json"), JSON.stringify(bad));
    run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
  }
  for (const username of ["gitlab-bot", "renovate-bot", "dependabot"]) {
    writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, author: { username } }));
    writeFileSync(path.join(temp, "notes.json"), "[]");
    run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
    writeFileSync(path.join(temp, "notes.json"), goodNotes);
    run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  }
  writeFileSync(path.join(temp, "notes.json"), goodNotes);
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: base }));
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")], false);
  run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
  writeFileSync(path.join(repo, ".gitlab-ci.yml"), "# Workflow-only audit fixture\n");
  run("git", ["add", ".gitlab-ci.yml"]); run("git", ["commit", "-qm", "Workflow-only audited change"]);
  const workflowHead = run("git", ["rev-parse", "HEAD"]);
  env = { ...env, CI_COMMIT_SHA: workflowHead, CI_MERGE_REQUEST_DIFF_BASE_SHA: head };
  const workflowMR = { ...mr, sha: workflowHead, diff_refs: { base_sha: head, head_sha: workflowHead } };
  writeFileSync(path.join(temp, "notes.json"), "[]");
  for (const username of ["gitlab-bot", "renovate-bot", "dependabot"]) {
    writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...workflowMR, author: { username } }));
    run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
  }
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")]);
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  mkdirSync(path.join(repo, "docs"));
  writeFileSync(path.join(repo, "docs/guide.md"), "Documentation-only fixture.\n");
  run("git", ["add", "docs/guide.md"]); run("git", ["commit", "-qm", "Documentation-only change"]);
  const docsHead = run("git", ["rev-parse", "HEAD"]);
  env = { ...env, CI_COMMIT_SHA: docsHead, CI_MERGE_REQUEST_DIFF_BASE_SHA: workflowHead };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: docsHead, diff_refs: { base_sha: workflowHead, head_sha: docsHead } }));
  writeFileSync(path.join(temp, "notes.json"), "[]");
  rmSync(path.join(temp, "pages"));
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  assert.throws(() => readFileSync(path.join(temp, "pages")), /ENOENT/, "Genuine docs-only changes remain exempt.");
  run("git", ["config", "diff.renames", "true"]);
  run("git", ["mv", "source/file-00000.ts", "docs/retired.md"]);
  run("git", ["commit", "-qm", "Rename application source into documentation"]);
  const renameHead = run("git", ["rev-parse", "HEAD"]);
  assert.equal(run("git", ["diff", "--name-status", `${docsHead}...${renameHead}`]), "R100\tsource/file-00000.ts\tdocs/retired.md");
  env = { ...env, CI_COMMIT_SHA: renameHead, CI_MERGE_REQUEST_DIFF_BASE_SHA: docsHead };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: renameHead, diff_refs: { base_sha: docsHead, head_sha: renameHead } }));
  const renamed = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(renamed.status, 1, "Moving application code into docs must still require audits.");
  assert.match(renamed.stderr, /missing exact-diff\/head GitLab MR audits/);
  assert.equal(readFileSync(path.join(temp, "pages"), "utf8"), "1\n", "The rename must reach the missing-notes check.");
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")]);
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  console.log("OK: actual GitLab producer/gate agree across 8,000 paths and page 2; stale, split, missing, moved-head, bot-author and source-to-docs rename bypass controls fail; genuine docs-only changes remain exempt.");
} finally { rmSync(temp, { recursive: true, force: true }); }
