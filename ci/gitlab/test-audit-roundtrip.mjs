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
 const input=args[args.indexOf('--input')+1],submittedBody=JSON.parse(fs.readFileSync(input)).body;
 // Recorded GitLab note 3992676650 removed the submitted report's final LF.
 let body=submittedBody.replace(/\\n+$/, '');
 if(process.env.FIXTURE_RESPONSE_MUTATION==='body') body+='Altered response content.';
 const notes=JSON.parse(fs.readFileSync(notesFile)); value={id:notes.length+1,body};
 if(process.env.FIXTURE_RESPONSE_MUTATION==='id') value.id=String(value.id);
 fs.appendFileSync(path.join(dir,'submitted-bodies'),JSON.stringify({submittedBody,returnedBody:body})+'\\n');
 notes.push(value); fs.writeFileSync(notesFile,JSON.stringify(notes));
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
  const expectedHash = run("bash", ["ci/gitlab/audit-diff-hash.sh"]);
  for (const report of ["Audit passed without a final LF.", "Audit passed with a final LF.\n", "First finding.\n\nSecond finding.\n", "First finding.\nSecond finding.\n\n"]) {
    writeFileSync(path.join(temp, "report"), report);
    run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
    const expectedBody = `<!-- d091-audit:v1 diff:${expectedHash} head:${head} -->\n${report}`.replace(/\n+$/, "");
    const submitted = JSON.parse(readFileSync(path.join(temp, "submitted-bodies"), "utf8").trim().split("\n").at(-1));
    assert.deepEqual(submitted, { submittedBody: expectedBody, returnedBody: expectedBody });
    assert.equal(readFileSync(path.join(temp, "report"), "utf8"), report, "Publishing must not rewrite the independent report.");
  }
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")]);
  const goodNotes = readFileSync(path.join(temp, "notes.json"), "utf8");
  const publisher = path.join(repo, "ci/gitlab/post-audit-comment.sh");
  const originalPublisher = readFileSync(publisher, "utf8");
  const canonicalization = '.replace(/\\n+$/, "")';
  assert.ok(originalPublisher.includes(canonicalization));
  writeFileSync(publisher, originalPublisher.replace(canonicalization, ""));
  run("git", ["add", "ci/gitlab/post-audit-comment.sh"]);
  run("git", ["commit", "-qm", "Fixture rollback of submitted-body canonicalization"]);
  const unnormalizedHead = run("git", ["rev-parse", "HEAD"]);
  env = { ...env, CI_COMMIT_SHA: unnormalizedHead };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: unnormalizedHead, diff_refs: { base_sha: base, head_sha: unnormalizedHead } }));
  writeFileSync(path.join(temp, "report"), "Independent audit passed.\n");
  const rollbackAttemptsBefore = readFileSync(path.join(temp, "post-attempts"), "utf8").trim().split("\n").length;
  const rollback = spawnSync("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")], { cwd: repo, env, encoding: "utf8" });
  assert.notEqual(rollback.status, 0);
  assert.match(rollback.stderr, /GitLab did not return the exact posted audit note/);
  assert.equal(readFileSync(path.join(temp, "post-attempts"), "utf8").trim().split("\n").length, rollbackAttemptsBefore + 1, "The rollback must reach one actual POST, not fail on checkout guards.");
  const rollbackBodies = JSON.parse(readFileSync(path.join(temp, "submitted-bodies"), "utf8").trim().split("\n").at(-1));
  assert.ok(rollbackBodies.submittedBody.endsWith("\n"));
  assert.equal(rollbackBodies.returnedBody, rollbackBodies.submittedBody.slice(0, -1));
  run("git", ["reset", "--hard", head]);
  env = { ...env, CI_COMMIT_SHA: head };
  writeFileSync(path.join(temp, "mr.json"), JSON.stringify(mr));
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
  for (const mutation of ["body", "id"]) {
    const result = spawnSync("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")], { cwd: repo, env: { ...env, FIXTURE_RESPONSE_MUTATION: mutation }, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /GitLab did not return the exact posted audit note/);
  }
  writeFileSync(path.join(temp, "notes.json"), goodNotes);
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
  // Operator ruling 2026-10-18 (narrows D-133): a doc-only MR still needs pre-pr-reviewer,
  // and must NOT need d091-reviewer. With no notes at all it fails on the prepr marker.
  const docsNoNotes = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(docsNoNotes.status, 1, "A docs-only MR still requires the pre-pr audit.");
  assert.match(docsNoNotes.stderr, /missing exact-diff\/head GitLab MR audits: prepr-audit:v1$/m,
    "A docs-only MR must require prepr only — never d091.");
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")]);
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  // The docs-only path now fetches notes where it used to exit before curl, so reset the
  // page counter the rename case below asserts on.
  rmSync(path.join(temp, "pages"), { force: true });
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
  // Markdown that is not documentation must not inherit the docs-only exemption.
  // Each case below is load-bearing: deleting the matching exclusion from
  // verify-audit-markers.sh makes this harness fail.
  for (const [file, why] of [
    ["apps/main/content/help/01-getting-started.md", "help content ships to users"],
    [".claude/agents/d091-reviewer.md", "agent instructions are this gate's own control plane"],
    [".codex/agents/pre-pr-reviewer.md", "the other agent harness is control plane too"],
    [".agents/skills/example.md", "shared skills are control plane too"],
    ["docs/audit-service/tools/example.mjs", "an executable under docs/ is not a document"],
    ["docs/README", "an extensionless file is not provably a document"],
    ["docs/example.md.ts", "a document extension mid-name must not win; the match is end-anchored"],
  ]) {
    const base = run("git", ["rev-parse", "HEAD"]);
    mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(repo, file), `Fixture: ${why}.\n`);
    run("git", ["add", file]);
    run("git", ["commit", "-qm", `Change ${file}`]);
    const head = run("git", ["rev-parse", "HEAD"]);
    assert.equal(run("git", ["diff", "--name-only", `${base}...${head}`]), file);
    env = { ...env, CI_COMMIT_SHA: head, CI_MERGE_REQUEST_DIFF_BASE_SHA: base };
    writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: head, diff_refs: { base_sha: base, head_sha: head } }));
    writeFileSync(path.join(temp, "notes.json"), "[]");
    rmSync(path.join(temp, "pages"), { force: true });
    const res = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(res.status, 1, `A change to ${file} must require audits (${why}).`);
    assert.match(res.stderr, /missing exact-diff\/head GitLab MR audits: d091-audit:v1, prepr-audit:v1/,
      `${file} must demand BOTH audits: it is code, not documentation.`);
  }
  console.log("OK: actual GitLab producer/gate agree across 8,000 paths and page 2; submitted bodies survive provider LF normalization, production-only rollback and altered body/id responses fail; stale, split, missing, moved-head, bot-author and source-to-docs rename bypass controls fail; docs-only changes require the pre-pr audit but not d091, while help content, agent instructions under .claude/.codex/.agents, and executables or extensionless files under docs/ require both.");
} finally { rmSync(temp, { recursive: true, force: true }); }
