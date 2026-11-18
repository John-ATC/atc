#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// create-release-branch.sh pushes with the job token, which starts no pipeline (#652). It must
// create the branch exactly at the verified revision, never move an existing one, and trigger
// the release pipeline itself with the token in the request body.
const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-release-branch-"));
const work = path.join(temp, "work"), remote = path.join(temp, "group/atc.git");
mkdirSync(path.join(work, "ci/gitlab"), { recursive: true });
mkdirSync(path.join(work, "bin"));
writeFileSync(path.join(work, ".gitignore"), "bin/\ncalls\n");
for (const file of ["assert-git-metadata.sh", "owned-isolation-provenance.mjs", "require-vars.sh", "verify-revision.sh", "create-release-branch.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(work, "ci/gitlab", file));
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CI_|RELEASE_VERSION|GIT_CONFIG)/.test(key)));
const run = (cmd, args, cwd = work) => {
  const result = spawnSync(cmd, args, { cwd, env: clean, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const branchAt = (name) => spawnSync("git", ["rev-parse", "--verify", "-q", `refs/heads/${name}`], { cwd: remote, env: clean, encoding: "utf8" }).stdout.trim();
try {
  run("git", ["init", "-q", "-b", "dev"]);
  run("git", ["config", "user.email", "release@example.invalid"]);
  run("git", ["config", "user.name", "Release fixture"]);
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Older"]);
  const older = run("git", ["rev-parse", "HEAD"]);
  run("git", ["commit", "-q", "--allow-empty", "-m", "Release candidate"]);
  const sha = run("git", ["rev-parse", "HEAD"]);
  run("git", ["init", "-q", "--bare", remote], temp);
  // dev moves on after the pipeline started: the branch must still be cut at the verified SHA.
  run("git", ["commit", "-q", "--allow-empty", "-m", "Later on dev"]);
  run("git", ["push", "-q", remote, "dev"]);
  run("git", ["reset", "-q", "--hard", sha]);
  writeFileSync(path.join(work, "bin/curl"), `#!${process.execPath}
require("node:fs").appendFileSync("calls", JSON.stringify(process.argv.slice(2)) + "\\n");
process.exit(process.env.CURL_FAIL ? 22 : 0);
`, { mode: 0o755 });
  // Simulates another writer creating the branch between the existence check and the push.
  const realGit = spawnSync("sh", ["-c", "command -v git"], { env: clean, encoding: "utf8" }).stdout.trim();
  writeFileSync(path.join(work, "bin/git"), `#!${process.execPath}
const { spawnSync } = require("node:child_process"), e = process.env;
const result = spawnSync(${JSON.stringify(realGit)}, process.argv.slice(2), { stdio: "inherit" });
if (e.RACE_REF && process.argv.includes("ls-remote")) spawnSync(${JSON.stringify(realGit)}, ["update-ref", e.RACE_REF, e.RACE_SHA], { cwd: ${JSON.stringify(remote)} });
process.exit(result.status ?? 1);
`, { mode: 0o755 });
  const token = "glcbt-fixture-token";
  const env = { ...clean, PATH: `${work}/bin:${clean.PATH}`, RELEASE_VERSION: "1.2.3", CI_API_V4_URL: "https://gitlab.invalid/api/v4", CI_PROJECT_ID: "42", CI_COMMIT_SHA: sha, CI_SERVER_URL: `file://${temp}`, CI_PROJECT_PATH: "group/atc", CI_JOB_TOKEN: token };
  const attempt = (extra = {}) => {
    writeFileSync(path.join(work, "calls"), "");
    const result = spawnSync("bash", ["ci/gitlab/create-release-branch.sh"], { cwd: work, env: { ...env, ...extra }, encoding: "utf8" });
    const calls = readFileSync(path.join(work, "calls"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    return { ...result, calls };
  };
  let count = 0;

  const created = attempt();
  assert.equal(created.status, 0, created.stderr);
  assert.equal(branchAt("release/1.2.3"), sha, "release branch is not at the verified revision");
  assert.equal(created.calls.length, 1, "the release pipeline must be triggered exactly once");
  const args = created.calls[0];
  assert.ok(args.includes(`token=${token}`) && args.includes("ref=release/1.2.3"), `trigger body: ${args}`);
  assert.equal(args.at(-1), "https://gitlab.invalid/api/v4/projects/42/trigger/pipeline");
  assert.ok(!args.at(-1).includes(token), "job token leaked into the trigger URL");
  assert.doesNotMatch(created.stdout + created.stderr, new RegExp(token));
  count++;

  // A branch at another commit is refused, not fast-forwarded: the branches API it replaces refused too.
  run("git", ["update-ref", "refs/heads/release/2.0.0", older], remote);
  const existing = attempt({ RELEASE_VERSION: "2.0.0" });
  assert.notEqual(existing.status, 0);
  assert.match(existing.stderr, /already exists at another commit/);
  assert.equal(branchAt("release/2.0.0"), older, "an existing release branch moved");
  assert.equal(existing.calls.length, 0);
  count++;

  // A failed trigger leaves the branch pushed; the retry resumes it instead of refusing, or the
  // release could not proceed without deleting a protected branch.
  const failedTrigger = attempt({ RELEASE_VERSION: "5.0.0", CURL_FAIL: "1" });
  assert.notEqual(failedTrigger.status, 0);
  assert.equal(branchAt("release/5.0.0"), sha);
  const resumed = attempt({ RELEASE_VERSION: "5.0.0" });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.calls.length, 1, "the retry must trigger the release pipeline");
  assert.equal(branchAt("release/5.0.0"), sha);
  count++;

  // The push is create-only: a branch that appears after the check is not moved.
  const raced = attempt({ RELEASE_VERSION: "6.0.0", RACE_REF: "refs/heads/release/6.0.0", RACE_SHA: older });
  assert.notEqual(raced.status, 0);
  assert.equal(branchAt("release/6.0.0"), older, "a concurrently created release branch moved");
  assert.equal(raced.calls.length, 0);
  count++;

  // A failed existence check is not "absent".
  const unreachable = attempt({ CI_PROJECT_PATH: "group/missing", RELEASE_VERSION: "3.0.0" });
  assert.notEqual(unreachable.status, 0);
  assert.match(unreachable.stderr, /could not check/);
  assert.equal(unreachable.calls.length, 0);
  count++;

  for (const extra of [{ RELEASE_VERSION: "1.2" }, { RELEASE_VERSION: "v4.0.0" }, { RELEASE_VERSION: "4.0.0", CI_JOB_TOKEN: "" }, { RELEASE_VERSION: "4.0.0", CI_COMMIT_SHA: "0".repeat(40) }]) {
    const refused = attempt(extra);
    assert.notEqual(refused.status, 0, JSON.stringify(extra));
    assert.equal(refused.calls.length, 0, JSON.stringify(extra));
    assert.equal(branchAt("release/4.0.0"), "", JSON.stringify(extra));
    count++;
  }
  console.log(`OK: ${count} release-branch checks; exact revision, no overwrite, retry resumes, token kept out of URLs.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
