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
    { CI_PIPELINE_SOURCE: "merge_request_event" }, { CI_PIPELINE_SOURCE: "pipeline" }, { CI_PIPELINE_SOURCE: "trigger" }, { CI_PIPELINE_SOURCE: "" },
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
  // The nightly and the manual run are the same check (#666); every other condition still holds.
  for (const source of ["schedule", "web"]) {
    writeFileSync(path.join(temp, "commands"), "");
    assert.equal(spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...env, CI_PIPELINE_SOURCE: source }, encoding: "utf8" }).status, 0, source);
    assert.deepEqual(readFileSync(path.join(temp, "commands"), "utf8").trim().split("\n"), ["rls:check", "grants:check"]);
    assert.notEqual(spawnSync("bash", ["ci/gitlab/test-drift.sh"], { cwd: temp, env: { ...env, CI_PIPELINE_SOURCE: source, CI_COMMIT_REF_PROTECTED: "false" }, encoding: "utf8" }).status, 0, source);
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

  // #685: a reset is judged by what every reader of the URL will connect to. Only the job's own
  // local database passes without ATC_SHARED_RAG_PROJECT_REF; a remote one passes only when that
  // variable is set and the URL shows a single, different project. The target name decides nothing.
  const ref = "abcdefghijklmnopqrst", other = "zyxwvutsrqponmlkjihg";
  const pooler = project => `postgresql://postgres.${project}:pw@aws-0-eu.pooler.supabase.com:5432/postgres`;
  const direct = project => `postgresql://postgres:pw@db.${project}.supabase.co:5432/postgres`;
  const owned = "postgresql://postgres:pw@docker:15432/atc_test";
  const rows = [];
  for (const target of ["main", "rag"]) {
    rows.push(
      // The job's own database, with and without the variable.
      [target, owned, undefined, false], [target, owned, ref, false], [target, owned, "", false],
      [target, "postgres://postgres:pw@localhost:54322/postgres", undefined, false],
      [target, "postgresql://postgres:pw@127.0.0.1/postgres", undefined, false], [target, "postgresql://postgres:pw@[::1]:5432/postgres", undefined, false],
      // Another project, named and readable.
      [target, pooler(other), ref, false], [target, direct(other), ref, false],
      // The shared project, in every place its reference can sit.
      [target, pooler(ref), ref, true], [target, direct(ref), ref, true], [target, direct(ref).replace(ref, ref.toUpperCase()), ref, true],
      [target, pooler(ref).replace(".", "%2E"), ref, true], [target, `postgresql://postgres:pw@docker:15432/${ref}`, ref, true],
      // Variable unset or empty: nothing remote, the shared project included, under either target.
      [target, pooler(ref), undefined, true], [target, direct(ref), undefined, true], [target, pooler(other), undefined, true],
      [target, direct(other), "", true], [target, "postgresql://db.invalid/postgres", undefined, true],
      // What the reset client reads differently from Node: a second @, several hosts, an encoded host.
      [target, `postgresql://postgres:pw@docker:15432@db.${ref}.supabase.co/postgres`, other, true],
      [target, `postgresql://postgres:p@w@docker:15432/postgres`, undefined, true],
      [target, `postgresql://postgres:pw@docker:15432,db.${other}.supabase.co:5432/postgres`, undefined, true],
      [target, `postgresql://postgres:pw@db.${other}.supabase.co,db.${other}.supabase.co/postgres`, ref, true],
      [target, "postgresql://postgres:pw@dock%65r:15432/postgres", undefined, true],
      // Parameters and fragments can replace the host.
      [target, `${owned}?host=db.${other}.supabase.co`, undefined, true], [target, `${owned}?hostaddr=203.0.113.7`, undefined, true],
      [target, `${owned}?service=shared`, undefined, true], [target, `${direct(other)}?sslmode=require`, ref, true], [target, `${owned}#x`, undefined, true],
      // A raw address or an unfamiliar name shows no project.
      [target, "postgresql://postgres:pw@203.0.113.7:5432/postgres", ref, true], [target, "postgresql://postgres:pw@[2001:db8::1]:5432/postgres", ref, true],
      [target, "postgresql://postgres:pw@2130706433/postgres", ref, true], [target, "postgresql://postgres:pw@0x7f.1/postgres", undefined, true],
      [target, "postgresql://postgres:pw@[0:0:0:0:0:0:0:1]/postgres", undefined, true], [target, "postgresql://postgres:pw@localhost.:5432/postgres", undefined, true],
      [target, "postgresql://postgres:pw@db.invalid:5432/postgres", ref, true], [target, `postgresql://postgres:pw@aws-0-eu.pooler.supabase.com:5432/postgres`, ref, true],
      [target, `postgresql://postgres.${other}:pw@pooler.invalid:5432/postgres`, ref, true],
      // Not a usable URL or reference at all.
      [target, pooler(other), "not-a-reference", true], [target, "not a url", ref, true], [target, undefined, ref, true], [target, "", undefined, true],
      [target, "https://docker:15432/x", ref, true], [target, "postgresql://postgres:pw@docker:15432/a b", undefined, true],
      [target, "postgresql://postgres:pw@docker\\@db.invalid/postgres", undefined, true], [target, "postgresql://postgres:%E0%A4%A@docker/postgres", undefined, true],
    );
  }
  rows.push(["other", owned, ref, true], [undefined, owned, ref, true]);
  for (const [target, url, shared, refused] of rows) {
    const reason = resetRefusal(target, url, shared);
    assert.equal(reason !== null, refused, `${target} ${shared} ${rows.findIndex(row => row[1] === url)}: ${reason}`);
    if (reason) for (const part of ["pw", ref, other, "supabase", "docker", "invalid", "203.0", "://"]) assert.ok(!reason.includes(part), "a refusal must not quote the URL");
    count++;
  }
  const guard = (target, extra) => spawnSync(process.execPath, [path.join(root, "ci/gitlab/reset-target-guard.mjs"), target], { env: { PATH: clean.PATH, ...extra }, encoding: "utf8" });
  for (const target of ["main", "rag"]) { assert.equal(guard(target, { RESET_GUARD_DB_URL: owned }).status, 0); count++; }
  for (const [target, extra] of [
    ["rag", { RESET_GUARD_DB_URL: pooler(ref), ATC_SHARED_RAG_PROJECT_REF: ref }], ["rag", { RESET_GUARD_DB_URL: pooler(other) }],
    ["main", { RESET_GUARD_DB_URL: pooler(ref) }], ["main", { RESET_GUARD_DB_URL: direct(other) }], ["rag", {}],
  ]) {
    const refused = guard(target, extra);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, new RegExp(`^ERROR: refusing to reset the ${target} database: .+\\(#685\\)\\.$`, "m"));
    assert.doesNotMatch(refused.stdout + refused.stderr, /postgres(ql)?:\/\/|pooler|supabase\.co/);
    count++;
  }
  // The reset itself asks too, before it opens a connection, so no caller can skip the guard.
  const reset = readFileSync(path.join(root, "scripts/ci-reset-test-db.ts"), "utf8");
  const asked = reset.indexOf("resetRefusal(target, dbUrl, process.env.ATC_SHARED_RAG_PROJECT_REF)");
  assert.ok(asked > 0 && asked < reset.indexOf("postgres(dbUrl"), "ci-reset-test-db.ts must ask the guard before it connects"); count++;
  // The guard has to stand before the first command that reaches the database.
  const preparation = readFileSync(path.join(root, "ci/gitlab/prepare-test-db.sh"), "utf8");
  const guardAt = preparation.indexOf('RESET_GUARD_DB_URL="$database_url" node "$script_dir/reset-target-guard.mjs" "$target"\n');
  assert.ok(guardAt > 0 && guardAt < preparation.indexOf("pnpm "), "prepare-test-db.sh must run the guard before any pnpm command"); count++;
  console.log(`OK: ${count} TEST drift event/scope/target, RAG-only, aggregate-status and shared-RAG reset-guard checks; no database request.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
