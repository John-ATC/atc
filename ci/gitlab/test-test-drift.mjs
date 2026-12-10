#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resetRefusal } from "./reset-target-guard.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-test-drift-"));
mkdirSync(path.join(temp, "ci/gitlab"), { recursive: true });
mkdirSync(path.join(temp, "bin"));
writeFileSync(path.join(temp, ".gitignore"), "bin/\ncommands\nci-receipts/\n");
for (const file of ["assert-git-metadata.sh", "owned-isolation-provenance.mjs", "test-drift.sh", "require-vars.sh", "verify-revision.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(temp, "ci/gitlab", file));
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CI_|SUPABASE_|PROD_DB_URL|RLS_|GRANTS_|ATC_TEST_DRIFT_|ATC_SHARED_RAG_|RESET_GUARD_)/.test(key)));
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
const rag=e.ATC_TEST_DRIFT_TARGETS==="rag";
a.equal(e.SUPABASE_DB_URL,rag?undefined:e.SUPABASE_TEST_DB_URL); a.equal(e.SUPABASE_RAG_DB_URL,e.SUPABASE_RAG_TEST_DB_URL);
a.equal(e.RLS_ALLOW_NO_TARGETS,"false"); a.equal(e.GRANTS_ALLOW_NO_TARGETS,"false");
const command=process.argv.slice(2).join(" "); a.ok((rag?["rls:check --target=rag","grants:check --target=rag"]:["rls:check","grants:check"]).includes(command),"non-read-only or wrongly scoped command");
fs.appendFileSync("commands",command+"\\n"); process.exit(Number(e[command.startsWith("rls:check")?"RLS_STATUS":"GRANTS_STATUS"]||0));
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
  // RAG-only (#689) is a named request: it scopes both checks to the RAG target, says out loud that
  // main is not checked, and records that in the receipt. It is never reached by a URL going missing.
  const ragOnly = { ...env, ATC_TEST_DRIFT_TARGETS: "rag", SUPABASE_TEST_DB_URL: undefined };
  for (const [rls, grants] of [[0, 0], [7, 0], [0, 9], [7, 9]]) {
    writeFileSync(path.join(temp, "commands"), "");
    const result = spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...ragOnly, RLS_STATUS: String(rls), GRANTS_STATUS: String(grants) }, encoding: "utf8" });
    assert.equal(result.status === 0, rls === 0 && grants === 0, result.stderr);
    assert.match(result.stdout, /^NOTICE: the main-app database is NOT checked by this run; only the RAG target is compared\. No main TEST database exists \(#689\)\.$/m);
    assert.deepEqual(readFileSync(path.join(temp, "commands"), "utf8").trim().split("\n"), ["rls:check --target=rag", "grants:check --target=rag"]);
    assert.deepEqual(JSON.parse(readFileSync(path.join(temp, "ci-receipts/test-drift.json"), "utf8")), { commit: sha, target: "test", main: "not-checked", rls, grants });
    count++;
  }
  for (const extra of [
    { SUPABASE_RAG_TEST_DB_URL: "" }, { SUPABASE_RAG_TEST_DB_URL: undefined },
    // A main URL beside the request means main can be checked again: refuse rather than keep skipping it.
    { SUPABASE_TEST_DB_URL: env.SUPABASE_TEST_DB_URL },
    { ATC_TEST_DRIFT_TARGETS: "main" }, { ATC_TEST_DRIFT_TARGETS: "" }, { ATC_TEST_DRIFT_TARGETS: "all" }, { ATC_TEST_DRIFT_TARGETS: "RAG" },
    { CI_COMMIT_REF_PROTECTED: "false" }, { CI_ENVIRONMENT_NAME: "test-drift" }, { SUPABASE_RAG_PROD_DB_URL: "postgres://forbidden.invalid/prod" },
  ]) {
    writeFileSync(path.join(temp, "commands"), "");
    const result = spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...ragOnly, ...extra }, encoding: "utf8" });
    assert.notEqual(result.status, 0, JSON.stringify(extra));
    assert.equal(readFileSync(path.join(temp, "commands"), "utf8"), "");
    assert.doesNotMatch(result.stdout + result.stderr, /postgres:\/\//);
    count++;
  }
  // Without the request, a missing main URL still fails: both-target behaviour is unchanged.
  assert.notEqual(spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...env, SUPABASE_TEST_DB_URL: undefined }, encoding: "utf8" }).status, 0); count++;

  // The shared RAG database is refused for a reset by what the URL names (#685), and a remote RAG
  // URL is refused outright when nothing says which project is the shared one.
  const ref = "abcdefghijklmnopqrst", other = "zyxwvutsrqponmlkjihg";
  const pooler = project => `postgresql://postgres.${project}:pw@aws-0-eu.pooler.supabase.com:5432/postgres`;
  const direct = project => `postgresql://postgres:pw@db.${project}.supabase.co:5432/postgres`;
  for (const [target, url, shared, refused] of [
    ["rag", "postgresql://postgres:pw@docker:15432/atc_rag_test", undefined, false],
    ["main", "postgresql://postgres:pw@docker:15432/postgres", undefined, false],
    ["rag", "postgresql://postgres:pw@docker:15432/atc_rag_test", ref, false],
    ["rag", pooler(other), ref, false], ["rag", direct(other), ref, false], ["main", pooler(other), undefined, false],
    ["rag", pooler(ref), ref, true], ["rag", direct(ref), ref, true], ["rag", direct(ref).replace(ref, ref.toUpperCase()), ref, true],
    ["rag", pooler(ref).replace(".", "%2E"), ref, true],
    // The shared project is refused under either name: handing it over as "main" changes nothing.
    ["main", pooler(ref), ref, true], ["main", direct(ref), ref, true],
    ["rag", pooler(other), undefined, true], ["rag", pooler(other), "", true], ["rag", "postgresql://rag.invalid/rag", undefined, true],
    ["rag", pooler(other), "not-a-reference", true], ["rag", "not a url", ref, true], ["rag", undefined, ref, true],
    ["rag", "https://docker:15432/x", ref, true], ["other", pooler(other), ref, true],
  ]) {
    const reason = resetRefusal(target, url, shared);
    assert.equal(reason !== null, refused, `${target} ${shared}: ${reason}`);
    if (reason) for (const secretish of ["pw", ref, other, "supabase"]) assert.ok(!reason.includes(secretish), "a refusal must not quote the URL");
    count++;
  }
  const guard = (target, extra) => spawnSync(process.execPath, [path.join(root, "ci/gitlab/reset-target-guard.mjs"), target], { env: { PATH: clean.PATH, ...extra }, encoding: "utf8" });
  assert.equal(guard("rag", { RESET_GUARD_DB_URL: "postgresql://postgres:pw@docker:15432/atc_rag_test" }).status, 0);
  for (const extra of [{ RESET_GUARD_DB_URL: pooler(ref), ATC_SHARED_RAG_PROJECT_REF: ref }, { RESET_GUARD_DB_URL: pooler(other) }, {}]) {
    const refused = guard("rag", extra);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^ERROR: refusing to reset the rag database: .+\(#685\)\.$/m);
    assert.doesNotMatch(refused.stdout + refused.stderr, /postgres(ql)?:\/\/|pooler/);
    count++;
  }
  // The guard has to stand before the first command that reaches the database.
  const preparation = readFileSync(path.join(root, "ci/gitlab/prepare-test-db.sh"), "utf8");
  const guardAt = preparation.indexOf('RESET_GUARD_DB_URL="$database_url" node "$script_dir/reset-target-guard.mjs" "$target"\n');
  assert.ok(guardAt > 0 && guardAt < preparation.indexOf("pnpm "), "prepare-test-db.sh must run the guard before any pnpm command"); count++;
  console.log(`OK: ${count} TEST drift event/scope/target, RAG-only, aggregate-status and shared-RAG reset-guard checks; no database request.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
