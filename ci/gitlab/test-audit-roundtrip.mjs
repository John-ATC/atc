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
mkdirSync(path.join(repo, ".gitlab"));
// Every list entry must name a real file, so the fixture keeps its own list and protected file.
writeFileSync(path.join(repo, ".gitlab/CODEOWNERS"), "# Protected files (a full-line comment).\n/.gitlab/CODEOWNERS @owner\n/apps/main/src/lib/env.ts @owner # env schema\n/apps/main/src/lib/env#x.ts @owner\n");
mkdirSync(path.join(repo, "apps/main/src/lib"), { recursive: true });
writeFileSync(path.join(repo, "apps/main/src/lib/env.ts"), "export {};\n");
// A real file with "#" in its name: only a whitespace-led "#" may start an inline comment.
writeFileSync(path.join(repo, "apps/main/src/lib/env#x.ts"), "export {};\n");
for (const file of ["assert-git-metadata.sh", "post-audit-comment.sh", "require-vars.sh", "audit-diff-hash.sh", "verify-audit-markers.sh", "check-audit-notes.mjs", "check-protected-paths.sh"]) {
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
  writeFileSync(path.join(temp, "report"), "Independent audit passed.\n**Status**: clean — no findings\n");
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
 const notes=JSON.parse(fs.readFileSync(notesFile)),at=new Date(Date.UTC(2026,10,16,0,0,notes.length)).toISOString(); value={id:notes.length+1,body,created_at:at,updated_at:at};
 if(process.env.FIXTURE_RESPONSE_MUTATION==='id') value.id=String(value.id);
 fs.appendFileSync(path.join(dir,'submitted-bodies'),JSON.stringify({submittedBody,returnedBody:body})+'\\n');
 notes.push(value); fs.writeFileSync(notesFile,JSON.stringify(notes));
}else if(endpoint.includes('/notes/') && !endpoint.includes('?')){
 const note=JSON.parse(fs.readFileSync(notesFile)).find(n=>String(n.id)===endpoint.split('/').at(-1));
 if(!note) process.exit(22);
 value=note;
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
  for (const report of ["Audit passed without a final LF.\n**Status**: clean", "Audit passed with a final LF.\n**Status**: clean\n", "First note.\n\n**Status**: clean\n", "First note.\n**Status**: clean\n\n"]) {
    writeFileSync(path.join(temp, "report"), report);
    run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
    const expectedBody = `<!-- d091-audit:v1 diff:${expectedHash} head:${head} must-fix:0 -->\n${report}`.replace(/\n+$/, "");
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
  writeFileSync(path.join(temp, "report"), "Independent audit passed.\n**Status**: clean — no findings\n");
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
  // A marker counts only on a note's first line: another auditor's report that quotes the current
  // d091 marker line must not stand in for the d091 audit (!41 round-1 d091 finding).
  {
    const posted = readFileSync(path.join(temp, "notes.json"), "utf8");
    const d091Line = JSON.parse(posted).find(n => n.body.startsWith("<!-- d091-audit:v1")).body.split("\n")[0];
    const at = { created_at: "2026-11-17T05:00:00.000Z", updated_at: "2026-11-17T05:00:00.000Z" };
    const withoutD091 = JSON.parse(posted).filter(n => !n.body.startsWith("<!-- d091-audit:v1"));
    const quoting = { id: 90030, ...at, body: `${d091Line.replace("d091-audit:v1", "defect-audit:v1")}\nReproduced with:\n${d091Line}\n\n**Status**: clean` };
    writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...withoutD091, quoting]));
    const quoted = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(quoted.status, 1, "A quoted marker line must not satisfy the required audit.");
    assert.match(quoted.stderr, /missing exact-diff\/head GitLab MR audits: d091-audit:v1/);
    writeFileSync(path.join(temp, "report"), `Reproduced with:\n${d091Line}\n\n**Status**: clean\n`);
    run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "defect-audit:v1", path.join(temp, "report")], false);
    writeFileSync(path.join(temp, "report"), "Independent audit passed.\n**Status**: clean — no findings\n");
    writeFileSync(path.join(temp, "notes.json"), posted);
  }
  // #631: a current marker proves the audit ran on this revision, not that it came back clean.
  const reportFile = path.join(temp, "report");
  const attempts = () => readFileSync(path.join(temp, "post-attempts"), "utf8").trim().split("\n").length;
  for (const inconsistent of ["* 🚨 BLOCKER · a.ts:1 — rule — why\n\n**Status**: clean\n", "- 🚨 BLOCKER · a.ts:1 — rule — why\n\n**Status**: clean\n", "- 🚨 BLOCKER · a.ts:1 — rule — why\n\n**Status**: 2 must-fix\n", "No status line.\n", "- **Status**: clean\n", "**Status**: clean\n**Status**: clean\n"]) {
    writeFileSync(reportFile, inconsistent);
    const before = attempts();
    const refused = spawnSync("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", reportFile], { cwd: repo, env, encoding: "utf8" });
    assert.notEqual(refused.status, 0, `A report whose must-fix count is not derivable must not be posted:\n${inconsistent}`);
    assert.equal(attempts(), before, "The refusal must happen before any POST.");
  }
  writeFileSync(reportFile, "- 🚨 BLOCKER · a.ts:1 — rule — why\n- ⚠️ WARNING · b.ts:2 — rule — why\n\n**Status**: 1 must-fix\n");
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", reportFile]);
  const blockingNote = JSON.parse(readFileSync(path.join(temp, "notes.json"), "utf8")).at(-1);
  assert.match(blockingNote.body, / must-fix:1 -->\n/, "The marker carries the count derived from the report.");
  // The clean d091 note posted above binds the same revision; it must not outvote this one.
  const blocked = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(blocked.status, 1, "A current marker reporting a must-fix finding must fail the gate.");
  assert.match(blocked.stderr, new RegExp(`d091-audit:v1 note ${blockingNote.id} must-fix finding 1 is neither fixed nor dismissed`));
  const withBlocker = readFileSync(path.join(temp, "notes.json"), "utf8");
  const edited = JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: note.body.replace(/^- 🚨.*\n/m, "") } : note);
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(edited));
  const editedResult = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(editedResult.status, 1, "A note whose findings no longer match its count must fail.");
  assert.match(editedResult.stderr, /declares must-fix:1 but lists 0/);
  writeFileSync(path.join(temp, "notes.json"), withBlocker);
  // The gate must hold the publisher's rules on its own: a hand-typed note can skip the publisher.
  const at = { created_at: "2026-11-16T01:00:00.000Z", updated_at: "2026-11-16T01:00:00.000Z" };
  const tag = k => `<!-- audit-dismiss:v1 note:${blockingNote.id} finding:${k} -->`;
  const goodReason = "Reason: false positive: the flagged path is unreachable here";
  for (const [extra, why] of [
    [[{ id: 90001, body: tag(1), ...at }], "a dismissal with no reason"],
    [[{ id: 90001, body: `${tag(1)}\nReason: false positive: 123456789`, ...at }], "a nine-character explanation"],
    [[{ id: 90001, body: `${tag(1)}\nReason: false positive:            x`, ...at }], "an explanation padded with spaces"],
    [[{ id: 90001, body: `${tag(1)}\nReason: pre-existing: present on dev before this MR`, ...at }], "a pre-existing claim with no tracking issue"],
    [[{ id: 90001, body: `${tag(1)}\n${goodReason}\nand a third line`, ...at }], "a dismissal with extra lines"],
    [[{ id: 90001, body: `${tag(1)}\nNote ${goodReason}`, ...at }], "a Reason line that does not start the line"],
    [[{ id: 90001, body: tag(1), ...at }, { id: 90003, body: goodReason, ...at }], "a reason that sits in a different note"],
    [[{ id: 90001, body: `${tag(1)}\n${goodReason}`, ...at, updated_at: "2026-11-16T02:00:00.000Z" }], "an edited dismissal"],
    [[{ id: 90001, body: `${tag(2)}\n${goodReason}`, ...at }], "a dismissal of a finding number the note does not have"],
  ]) {
    writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker), ...extra]));
    const result = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(result.status, 1, `The gate must not accept ${why}.`);
  }
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker), { id: 90001, body: `${tag(1)}\n${goodReason}`, ...at }]));
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  // A finding needs its own dismissal: dismissing finding 1 of a two-finding note leaves it open.
  const twoFindings = { ...blockingNote, id: 90004, ...at, body: blockingNote.body.replace("must-fix:1", "must-fix:2").replace("**Status**: 1 must-fix", "**Status**: 2 must-fix").replace(/^(- 🚨.*)$/m, "$1\n$1") };
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker), { id: 90001, body: `${tag(1)}\n${goodReason}`, ...at }, twoFindings,
    { id: 90005, body: `<!-- audit-dismiss:v1 note:90004 finding:1 -->\n${goodReason}`, ...at }]));
  const partly = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(partly.status, 1, "Each must-fix finding needs its own dismissal.");
  assert.match(partly.stderr, /note 90004 must-fix finding 2 is neither fixed nor dismissed/);
  // A marker edited after posting is not evidence, even when its numbers still agree.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, updated_at: "2026-11-17T00:00:00.000Z" } : note)));
  const editedMarker = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(editedMarker.status, 1, "An edited marker note must fail the gate.");
  assert.match(editedMarker.stderr, /was edited after posting/);
  // Editing the marker line onto another revision takes a blocking note out of the current set;
  // the edit itself must still fail the gate.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: note.body.replace(/ head:[a-f0-9]{40} /, ` head:${base} `), updated_at: "2026-11-17T00:00:00.000Z" } : note)));
  const movedMarker = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(movedMarker.status, 1, "A blocking note edited onto another revision must still fail the gate.");
  assert.match(movedMarker.stderr, /is an audit or dismissal note that was edited/);
  // The !35 attack: a blocking note edited to read clean (no 🚨 left) is caught by its marker line alone.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: note.body.replace("must-fix:1", "must-fix:0").replace(/^- 🚨.*\n/m, "").replace("**Status**: 1 must-fix", "**Status**: clean"), updated_at: "2026-11-17T00:00:00.000Z" } : note)));
  const editedClean = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(editedClean.status, 1, "A blocking note edited to read clean must fail the gate.");
  assert.match(editedClean.stderr, /is an audit or dismissal note that was edited/);
  // ...and one whose marker line was mangled is caught by its remaining 🚨 lines alone.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: note.body.replace("<!-- d091-audit:v1", "<!-- mangled"), updated_at: "2026-11-17T00:00:00.000Z" } : note)));
  const mangled = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(mangled.status, 1, "An edited note with a mangled marker but a remaining 🚨 must fail the gate.");
  assert.match(mangled.stderr, /is an audit or dismissal note that was edited/);
  // GitLab system notes always read as edited (updated_at 1 ms after created_at, observed on !39)
  // and quote commit subjects verbatim; one mentioning 🚨 must not wedge the gate.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker).filter(note => note.id !== blockingNote.id), { id: 90020, system: true, body: "added 1 commit\n\n- 🚨 a commit subject", created_at: "2026-11-17T01:00:00.661Z", updated_at: "2026-11-17T01:00:00.662Z" }]));
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  // Exactly one Status line: a second one cannot be used to hide the first.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: `${note.body}\n**Status**: 1 must-fix` } : note)));
  const twoStatus = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(twoStatus.status, 1, "A note with two Status lines must fail the gate.");
  assert.match(twoStatus.stderr, /no single Status line/);
  // The gate re-reads the Status line too: a count that agrees with the 🚨 lines but not with Status fails.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: note.body.replace("**Status**: 1 must-fix", "**Status**: clean") } : note)));
  const statusDisagrees = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(statusDisagrees.status, 1, "A Status line disagreeing with must-fix must fail the gate.");
  assert.match(statusDisagrees.stderr, /no single Status line agreeing with must-fix:1/);
  // Order must not matter: a clean re-post AFTER the blocking note does not outvote it either.
  const cleanFirst = JSON.parse(withBlocker).find(note => note.body.startsWith("<!-- d091-audit:v1") && note.body.includes("must-fix:0"));
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker), { ...cleanFirst, id: 90010, created_at: "2026-11-17T03:00:00.000Z", updated_at: "2026-11-17T03:00:00.000Z" }]));
  const cleanAfter = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(cleanAfter.status, 1, "A clean re-post after a blocking note at the same revision must not pass.");
  assert.match(cleanAfter.stderr, new RegExp(`note ${blockingNote.id} must-fix finding 1 is neither fixed nor dismissed`));
  // A 🚨 written in another list style would not be counted, so it fails rather than reading as clean.
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify(JSON.parse(withBlocker).map(note => note.id === blockingNote.id ? { ...note, body: note.body.replace("- 🚨", "* 🚨").replace("must-fix:1", "must-fix:0").replace("**Status**: 1 must-fix", "**Status**: clean") } : note)));
  const otherStyle = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(otherStyle.status, 1, "A 🚨 finding in another list style must fail the gate even when count and Status agree.");
  assert.match(otherStyle.stderr, /not written as "- 🚨/);
  const staleBlocking = { id: 90002, body: blockingNote.body.replace(/ head:[a-f0-9]{40} /, ` head:${base} `) };
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker), staleBlocking]));
  run("bash", ["scripts/post-audit-comment.sh", "--dismiss", url, "90002", "1", "false positive: a dismissal must bind to the current revision"], false);
  // A note that only quotes a marker below its first line is not an audit, so it cannot be dismissed against.
  const quotingNote = { id: 90050, created_at: "2026-11-16T01:00:00.000Z", updated_at: "2026-11-16T01:00:00.000Z", body: `Prose first.\n${blockingNote.body}` };
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(withBlocker), quotingNote]));
  run("bash", ["scripts/post-audit-comment.sh", "--dismiss", url, "90050", "1", "false positive: only a first-line marker is an audit"], false);
  writeFileSync(path.join(temp, "notes.json"), withBlocker);
  const cleanNote = JSON.parse(withBlocker).find(note => note.body.startsWith("<!-- d091-audit:v1") && note.body.includes("must-fix:0"));
  for (const [args, why] of [
    [[String(blockingNote.id), "1", "false positive: too short"], "an explanation under ten characters"],
    [[String(blockingNote.id), "1", "false positive:            x"], "an explanation padded with spaces"],
    [[String(blockingNote.id), "1", "pre-existing: present on dev before this MR"], "a pre-existing claim with no tracking issue"],
    [[String(blockingNote.id), "1", "looks fine to me, merging anyway"], "a reason in neither allowed form"],
    [[String(blockingNote.id), "1", "false positive: the first line is fine\nReason: but a second one is smuggled in"], "a multi-line reason"],
    [[String(blockingNote.id), "2", "pre-existing: present on dev before this MR, tracked in #612"], "a finding number past the note's count"],
    [[String(cleanNote.id), "1", "pre-existing: present on dev before this MR, tracked in #612"], "a note with no must-fix findings"],
    [["99999", "1", "pre-existing: present on dev before this MR, tracked in #612"], "a note that does not exist on this MR"],
  ]) {
    const refused = spawnSync("bash", ["scripts/post-audit-comment.sh", "--dismiss", url, ...args], { cwd: repo, env, encoding: "utf8" });
    assert.notEqual(refused.status, 0, `A dismissal must be refused for ${why}.`);
  }
  run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
  run("bash", ["scripts/post-audit-comment.sh", "--dismiss", url, String(blockingNote.id), "1", "pre-existing: present on dev before this MR, tracked in #612"]);
  assert.match(JSON.parse(readFileSync(path.join(temp, "notes.json"), "utf8")).at(-1).body, new RegExp(`^<!-- audit-dismiss:v1 note:${blockingNote.id} finding:1 -->\nReason: pre-existing: `));
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  writeFileSync(reportFile, "Independent audit passed.\n**Status**: clean — no findings\n");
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
  // d091 is not REQUIRED on a docs-only MR, but a blocker it did report still counts.
  const docsClean = readFileSync(path.join(temp, "notes.json"), "utf8");
  writeFileSync(path.join(temp, "report"), "- 🚨 BLOCKER · docs/guide.md:1 — rule — why\n\n**Status**: 1 must-fix\n");
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
  const docsBlocked = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(docsBlocked.status, 1, "A d091 blocker on a docs-only MR must not be ignored.");
  assert.match(docsBlocked.stderr, /d091-audit:v1 note \d+ must-fix finding 1 is neither fixed nor dismissed/);
  writeFileSync(path.join(temp, "notes.json"), docsClean);
  // The defect review (#633) is optional until it first runs, but a blocker it posts counts and needs a dismissal.
  writeFileSync(path.join(temp, "report"), "- 🚨 BLOCKER · docs/guide.md:1 — defect — reproduced\n\n**Status**: 1 must-fix\n");
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "defect-audit:v1", path.join(temp, "report")]);
  const defectNote = JSON.parse(readFileSync(path.join(temp, "notes.json"), "utf8")).at(-1);
  const defectBlocked = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(defectBlocked.status, 1, "A defect-review blocker must fail the gate although that review is optional.");
  assert.match(defectBlocked.stderr, new RegExp(`defect-audit:v1 note ${defectNote.id} must-fix finding 1 is neither fixed nor dismissed`));
  run("bash", ["scripts/post-audit-comment.sh", "--dismiss", url, String(defectNote.id), "1", "false positive: the guide line is prose, not behaviour"]);
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  writeFileSync(path.join(temp, "report"), "Independent audit passed.\n**Status**: clean — no findings\n");
  run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "other-audit:v1", path.join(temp, "report")], false);
  // Once the defect review has run, a new head needs a fresh one: an old blocking defect note
  // must not simply drop out of the current set (!41 round-1 defect-reviewer finding).
  const oldDefect = { ...defectNote, id: 90040, body: defectNote.body.replace(/ head:[a-f0-9]{40} /, ` head:${workflowHead} `) };
  writeFileSync(path.join(temp, "notes.json"), JSON.stringify([...JSON.parse(docsClean), oldDefect]));
  const staleDefect = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(staleDefect.status, 1, "A defect review that ran at an earlier head must be re-run at this one.");
  assert.match(staleDefect.stderr, /missing exact-diff\/head GitLab MR audits: defect-audit:v1/);
  writeFileSync(path.join(temp, "notes.json"), docsClean);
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
  // #632: an operator-protected path fails the gate until a commit trailer names that exact path.
  const postBoth = () => {
    run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "d091-audit:v1", path.join(temp, "report")]);
    run("bash", ["scripts/post-audit-comment.sh", "--gitlab", url, "prepr-audit:v1", path.join(temp, "report")]);
  };
  const atHead = (from) => {
    const to = run("git", ["rev-parse", "HEAD"]);
    env = { ...env, CI_COMMIT_SHA: to, CI_MERGE_REQUEST_DIFF_BASE_SHA: from };
    writeFileSync(path.join(temp, "mr.json"), JSON.stringify({ ...mr, sha: to, diff_refs: { base_sha: from, head_sha: to } }));
    writeFileSync(path.join(temp, "notes.json"), "[]");
  };
  const protectedBase = run("git", ["rev-parse", "HEAD"]);
  const approve = (file, blob) => run("git", ["commit", "-q", "--allow-empty", "-m", "Operator approval", "-m", `Operator-Approved-Path: ${file} ${blob}`]);
  writeFileSync(path.join(repo, "apps/main/src/lib/env.ts"), "export const NEXT_PUBLIC_NEW = 1;\n");
  run("git", ["commit", "-qam", "Expose a new public variable"]);
  const approvedBlob = run("git", ["rev-parse", "HEAD:apps/main/src/lib/env.ts"]);
  atHead(protectedBase); postBoth();
  const unapproved = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(unapproved.status, 1, "A change to an operator-protected path must fail the gate without approval.");
  assert.match(unapproved.stderr, new RegExp(`apps/main/src/lib/env\\.ts is operator-protected.*Operator-Approved-Path: apps/main/src/lib/env\\.ts ${approvedBlob}`));
  approve("apps/rag/src/lib/env.ts", approvedBlob);
  atHead(protectedBase); postBoth();
  run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
  approve("apps/main/src/lib/env.ts", "0".repeat(40));
  atHead(protectedBase); postBoth();
  run("bash", ["ci/gitlab/verify-audit-markers.sh"], false);
  approve("apps/main/src/lib/env.ts", approvedBlob);
  atHead(protectedBase); postBoth();
  run("bash", ["ci/gitlab/verify-audit-markers.sh"]);
  // An edit after approval changes the content the approval named, so it needs a fresh one.
  writeFileSync(path.join(repo, "apps/main/src/lib/env.ts"), "export const NEXT_PUBLIC_NEW = 1;\nexport const NEXT_PUBLIC_EVIL = 2;\n");
  run("git", ["commit", "-qam", "Fix-round edit after approval"]);
  atHead(protectedBase); postBoth();
  const editedAfter = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(editedAfter.status, 1, "Changing a protected file after its approval must fail the gate.");
  assert.match(editedAfter.stderr, /env\.ts is operator-protected/);
  run("git", ["reset", "-q", "--hard", "HEAD~1"]);
  // The "#"-named entry is a real protected file, not a truncated comment.
  {
    const before = run("git", ["rev-parse", "HEAD"]);
    writeFileSync(path.join(repo, "apps/main/src/lib/env#x.ts"), "export const changed = true;\n");
    run("git", ["commit", "-qam", "Change the #-named protected file"]);
    atHead(protectedBase); postBoth();
    const hashNamed = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(hashNamed.status, 1, "A protected file whose name contains # must still need approval.");
    assert.match(hashNamed.stderr, /env#x\.ts is operator-protected/);
    run("git", ["reset", "-q", "--hard", before]);
  }
  // A second list where GitLab would look first would change what it displays.
  for (const shadow of ["CODEOWNERS", "docs/CODEOWNERS"]) {
    const before = run("git", ["rev-parse", "HEAD"]);
    mkdirSync(path.join(repo, path.dirname(shadow)), { recursive: true });
    writeFileSync(path.join(repo, shadow), "/apps/main/src/lib/env.ts @owner\n");
    run("git", ["add", shadow]); run("git", ["commit", "-qm", `Add ${shadow}`]);
    atHead(protectedBase); postBoth();
    const shadowed = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(shadowed.status, 1, `${shadow} must fail the gate: it would shadow .gitlab/CODEOWNERS.`);
    assert.match(shadowed.stderr, /would shadow \.gitlab\/CODEOWNERS/);
    run("git", ["reset", "-q", "--hard", before]);
  }
  // The base revision's checker judges the MR: a branch that loosens its own copy is still caught.
  {
    const before = run("git", ["rev-parse", "HEAD"]);
    const checkerPath = path.join(repo, "ci/gitlab/check-protected-paths.sh");
    writeFileSync(checkerPath, readFileSync(checkerPath, "utf8").replace('patterns.has("/"+f)', "false"));
    writeFileSync(path.join(repo, "apps/main/src/lib/env.ts"), "export const NEXT_PUBLIC_LEAK = 1;\n");
    run("git", ["commit", "-qam", "Loosen the checker and change env.ts"]);
    atHead(before); postBoth();
    const loosened = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(loosened.status, 1, "A branch's own loosened checker must not judge it.");
    assert.match(loosened.stderr, /env\.ts is operator-protected/);
    // Only an MR whose base has no checker (the one introducing it) falls back to its own copy.
    run("git", ["reset", "-q", "--hard", before]);
    run("git", ["rm", "-q", "ci/gitlab/check-protected-paths.sh"]); run("git", ["commit", "-qm", "Base without a checker"]);
    const noChecker = run("git", ["rev-parse", "HEAD"]);
    run("git", ["checkout", "-q", before, "--", "ci/gitlab/check-protected-paths.sh"]);
    writeFileSync(path.join(repo, "apps/main/src/lib/env.ts"), "export const NEXT_PUBLIC_BOOT = 1;\n");
    run("git", ["add", "-A"]); run("git", ["commit", "-qm", "Introduce the checker with an unapproved change"]);
    atHead(noChecker); postBoth();
    const bootstrap = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(bootstrap.status, 1, "Without a base checker the head checker must still run.");
    assert.match(bootstrap.stderr, /env\.ts is operator-protected/);
    run("git", ["reset", "-q", "--hard", before]);
  }
  // An approved deletion that leaves its entry behind would wedge every later MR; it fails here.
  {
    const before = run("git", ["rev-parse", "HEAD"]);
    run("git", ["rm", "-q", "apps/main/src/lib/env.ts"]); run("git", ["commit", "-qm", "Delete a protected file"]);
    approve("apps/main/src/lib/env.ts", "deleted");
    atHead(before); postBoth();
    const orphaned = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(orphaned.status, 1, "Deleting a protected file without dropping its entry must fail.");
    assert.match(orphaned.stderr, /names no file at the head revision/);
    run("git", ["reset", "-q", "--hard", before]);
  }
  // Deleting the list is itself a protected change: the base side's list still counts.
  const listBase = run("git", ["rev-parse", "HEAD"]);
  run("git", ["rm", "-q", ".gitlab/CODEOWNERS"]); run("git", ["commit", "-qm", "Drop the protected-path list"]);
  atHead(listBase); postBoth();
  const listDeleted = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(listDeleted.status, 1, "Deleting .gitlab/CODEOWNERS must need operator approval.");
  assert.match(listDeleted.stderr, /\.gitlab\/CODEOWNERS is operator-protected/);
  // With no list on either side there is nothing to enforce, which must fail rather than pass.
  const noList = run("git", ["rev-parse", "HEAD"]);
  writeFileSync(path.join(repo, "unlisted.ts"), "export {};\n");
  run("git", ["add", "unlisted.ts"]); run("git", ["commit", "-qm", "Change with no list anywhere"]);
  atHead(noList); postBoth();
  const listless = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(listless.status, 1, "A range with no protected-path list on either side must fail closed.");
  assert.match(listless.stderr, /No protected paths found/);
  // A pattern the checker does not understand fails closed rather than protecting nothing.
  // Entries that would protect nothing fail closed: a glob, a directory with or without its
  // slash, and a missing file.
  for (const [pattern, message] of [["/apps/**/env.ts", /Unsupported CODEOWNERS pattern/], ["/apps/main/", /Unsupported CODEOWNERS pattern/], ["/apps/main", /names no file at the head revision/], ["/apps/main/src/lib/missing.ts", /names no file at the head revision/]]) {
    run("git", ["reset", "-q", "--hard", listBase]);
    writeFileSync(path.join(repo, ".gitlab/CODEOWNERS"), `${pattern} @owner\n`);
    run("git", ["commit", "-qam", `Use ${pattern}`]);
    atHead(listBase); postBoth();
    const unsupported = spawnSync("bash", ["ci/gitlab/verify-audit-markers.sh"], { cwd: repo, env, encoding: "utf8" });
    assert.equal(unsupported.status, 1, `The CODEOWNERS entry ${pattern} must fail closed.`);
    assert.match(unsupported.stderr, message);
  }
  console.log("OK: the base checker judges each MR; operator-protected paths need an Operator-Approved-Path trailer naming their exact final content; a deletion that keeps its entry, an edit after approval, a shadowing list, an entry naming no file, an unsupported pattern or a deleted list fails closed; must-fix findings fail the gate until each is dismissed with a reason, and an inconsistent report is never posted; actual GitLab producer/gate agree across 8,000 paths and page 2; submitted bodies survive provider LF normalization, production-only rollback and altered body/id responses fail; stale, split, missing, moved-head, bot-author and source-to-docs rename bypass controls fail; docs-only changes require the pre-pr audit but not d091, while help content, agent instructions under .claude/.codex/.agents, and executables or extensionless files under docs/ require both.");
} finally { rmSync(temp, { recursive: true, force: true }); }
