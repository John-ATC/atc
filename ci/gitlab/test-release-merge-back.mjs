#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// release_merge_back passes only when dev already holds the release or its merge-back MR has
// merged. The job token cannot open that MR (#652), so a miss must fail loudly with the steps,
// and it runs apart from deploy_production so a retry redeploys nothing.
const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-merge-back-"));
const work = path.join(temp, "work"), remote = path.join(temp, "remote.git");
mkdirSync(path.join(work, "ci/gitlab"), { recursive: true });
mkdirSync(path.join(work, "bin"));
writeFileSync(path.join(work, ".gitignore"), "bin/\ncalls\n");
for (const file of ["assert-git-metadata.sh", "owned-isolation-provenance.mjs", "require-vars.sh", "verify-revision.sh", "release-merge-back.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(work, "ci/gitlab", file));
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CI_|GIT_CONFIG|CURL_)/.test(key)));
const run = (cmd, args, cwd = work) => {
  const result = spawnSync(cmd, args, { cwd, env: clean, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
try {
  run("git", ["init", "-q", "-b", "dev"]);
  run("git", ["config", "user.email", "release@example.invalid"]);
  run("git", ["config", "user.name", "Merge-back fixture"]);
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Base"]);
  const base = run("git", ["rev-parse", "HEAD"]);
  run("git", ["commit", "-q", "--allow-empty", "-m", "Fix made on the release branch"]);
  const sha = run("git", ["rev-parse", "HEAD"]);
  const devOnly = run("git", ["commit-tree", `${base}^{tree}`, "-p", base, "-m", "Work on dev only"]);
  run("git", ["init", "-q", "--bare", remote], temp);
  run("git", ["remote", "add", "origin", remote]);
  run("git", ["push", "-q", "origin", `${sha}:refs/heads/release/1.2.3`, `${devOnly}:refs/heads/scratch`]);
  writeFileSync(path.join(work, "bin/curl"), `#!${process.execPath}
const e = process.env;
require("node:fs").appendFileSync("calls", JSON.stringify(process.argv.slice(2)) + "\\n");
if (e.CURL_FAIL) process.exit(22);
process.stdout.write(e.CURL_BODY ?? "[]");
`, { mode: 0o755 });
  const token = "glcbt-fixture-token";
  const env = { ...clean, PATH: `${work}/bin:${clean.PATH}`, CI_API_V4_URL: "https://gitlab.invalid/api/v4", CI_PROJECT_ID: "42", CI_PROJECT_URL: "https://gitlab.invalid/group/atc", CI_COMMIT_SHA: sha, CI_COMMIT_REF_NAME: "release/1.2.3", CI_JOB_TOKEN: token };
  const attempt = (devAt, extra = {}) => {
    run("git", ["update-ref", "refs/heads/dev", devAt], remote);
    writeFileSync(path.join(work, "calls"), "");
    const result = spawnSync("bash", ["ci/gitlab/release-merge-back.sh"], { cwd: work, env: { ...env, ...extra }, encoding: "utf8" });
    const calls = readFileSync(path.join(work, "calls"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    return { ...result, calls };
  };
  let count = 0;

  const contained = attempt(sha);
  assert.equal(contained.status, 0, contained.stderr);
  assert.equal(contained.calls.length, 0, "dev already holds the release; no MR lookup is needed");
  count++;

  const missing = attempt(devOnly);
  assert.equal(missing.status, 1, "a release with commits dev lacks must not pass silently");
  assert.match(missing.stderr, /merge-back\/1\.2\.3/);
  assert.match(missing.stderr, /branches\/new\?branch_name=merge-back\/1\.2\.3&ref=v1\.2\.3/);
  const lookup = missing.calls[0];
  assert.ok(lookup.includes(`JOB-TOKEN: ${token}`) && lookup.includes("source_branch=merge-back/1.2.3") && lookup.includes("state=merged")
    && lookup.includes("target_branch=dev"), `lookup: ${lookup}`);
  assert.ok(!lookup.at(-1).includes(token), "job token leaked into the lookup URL");
  count++;

  const merged = attempt(devOnly, { CURL_BODY: JSON.stringify([{ iid: 7, state: "merged" }]) });
  assert.equal(merged.status, 0, merged.stderr);
  count++;

  for (const extra of [{ CURL_FAIL: "1" }, { CURL_BODY: '{"message":"401 Unauthorized"}' }]) {
    const broken = attempt(devOnly, extra);
    assert.notEqual(broken.status, 0, `an unreadable MR lookup passed: ${JSON.stringify(extra)}`);
    count++;
  }
  console.log(`OK: ${count} merge-back checks; dev-contains, merged MR, missing merge-back and failed lookups.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
