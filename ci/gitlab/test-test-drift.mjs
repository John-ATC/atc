#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-test-drift-"));
mkdirSync(path.join(temp, "ci/gitlab"), { recursive: true });
mkdirSync(path.join(temp, "bin"));
writeFileSync(path.join(temp, ".gitignore"), "bin/\ncommands\nci-receipts/\n");
for (const file of ["assert-git-metadata.sh", "owned-isolation-provenance.mjs", "test-drift.sh", "require-vars.sh", "verify-revision.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(temp, "ci/gitlab", file));
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CI_|SUPABASE_|PROD_DB_URL|RLS_|GRANTS_)/.test(key)));
const run = (cmd, args) => {
  const result = spawnSync(cmd, args, { cwd: temp, env: clean, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
try {
  run("git", ["init", "-b", "trunk"]);
  run("git", ["config", "user.email", "drift@example.invalid"]);
  run("git", ["config", "user.name", "Drift fixture"]);
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Fixture"]);
  const sha = run("git", ["rev-parse", "HEAD"]);
  writeFileSync(path.join(temp, "bin/pnpm"), `#!${process.execPath}
const fs=require("node:fs"),a=require("node:assert/strict"),e=process.env;
a.equal(e.SUPABASE_DB_URL,e.SUPABASE_TEST_DB_URL); a.equal(e.SUPABASE_RAG_DB_URL,e.SUPABASE_RAG_TEST_DB_URL);
a.equal(e.RLS_ALLOW_NO_TARGETS,"false"); a.equal(e.GRANTS_ALLOW_NO_TARGETS,"false");
const command=process.argv.slice(2).join(" "); a.ok(["rls:check","grants:check"].includes(command),"non-read-only command");
fs.appendFileSync("commands",command+"\\n"); process.exit(Number(e[command==="rls:check"?"RLS_STATUS":"GRANTS_STATUS"]||0));
`, { mode: 0o755 });
  const env = { ...clean, PATH: `${temp}/bin:${clean.PATH}`, CI_PIPELINE_SOURCE: "push", CI_COMMIT_BRANCH: "trunk", CI_DEFAULT_BRANCH: "trunk", CI_COMMIT_SHA: sha, CI_COMMIT_REF_PROTECTED: "true", CI_ENVIRONMENT_NAME: "monitoring/test-drift", SUPABASE_TEST_DB_URL: "postgres://test-main.invalid/test", SUPABASE_RAG_TEST_DB_URL: "postgres://test-rag.invalid/test", SUPABASE_DB_URL: "stale-main", SUPABASE_RAG_DB_URL: "stale-rag", RLS_ALLOW_NO_TARGETS: "true", GRANTS_ALLOW_NO_TARGETS: "true" };
  let count = 0;
  for (const [rls, grants] of [[0, 0], [7, 0], [0, 9], [7, 9]]) {
    writeFileSync(path.join(temp, "commands"), "");
    const result = spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...env, RLS_STATUS: String(rls), GRANTS_STATUS: String(grants) }, encoding: "utf8" });
    assert.equal(result.status === 0, rls === 0 && grants === 0,
      `${result.stderr}\nfixture status: ${spawnSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd: temp, env: clean, encoding: "utf8" }).stdout}`);
    assert.deepEqual(readFileSync(path.join(temp, "commands"), "utf8").trim().split("\n"), ["rls:check", "grants:check"]);
    assert.deepEqual(JSON.parse(readFileSync(path.join(temp, "ci-receipts/test-drift.json"), "utf8")), { commit: sha, target: "test", rls, grants });
    count++;
  }
  for (const extra of [
    { CI_PIPELINE_SOURCE: "merge_request_event" }, { CI_PIPELINE_SOURCE: "schedule" }, { CI_PIPELINE_SOURCE: "web" },
    { CI_COMMIT_BRANCH: "release/1.2.3" }, { CI_COMMIT_BRANCH: "feature/work" }, { CI_DEFAULT_BRANCH: "" },
    { CI_COMMIT_REF_PROTECTED: "false" }, { CI_ENVIRONMENT_NAME: "monitoring/prod-drift" },
    { CI_COMMIT_SHA: "0".repeat(40) }, { SUPABASE_TEST_DB_URL: "" }, { SUPABASE_RAG_TEST_DB_URL: "" },
    { SUPABASE_RAG_TEST_DB_URL: env.SUPABASE_TEST_DB_URL },
    ...["PROD_DB_URL", "SUPABASE_PROD_DB_URL", "SUPABASE_RAG_PROD_DB_URL"].map(key => ({ [key]: "postgres://forbidden.invalid/prod" })),
  ]) {
    writeFileSync(path.join(temp, "commands"), "");
    const result = spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...env, ...extra }, encoding: "utf8" });
    assert.notEqual(result.status, 0, JSON.stringify(extra));
    assert.equal(readFileSync(path.join(temp, "commands"), "utf8"), "");
    assert.doesNotMatch(result.stdout + result.stderr, /postgres:\/\//);
    count++;
  }
  console.log(`OK: ${count} TEST drift event/scope/target and aggregate-status checks; no database request.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
