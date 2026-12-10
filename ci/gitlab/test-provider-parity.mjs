#!/usr/bin/env node
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const tsx = createRequire(import.meta.url).resolve("tsx");
const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "atc-provider-parity-")));
const repo = path.join(temp, "repo");
const bin = path.join(temp, "bin");
for (const dir of ["ci/gitlab", "scripts", "apps/main", "apps/rag"]) mkdirSync(path.join(repo, dir), { recursive: true });
mkdirSync(bin);
for (const file of ["assert-git-metadata.sh", "assert-protected-integration-ref.sh", "database-isolation.sh", "nightly-tests.sh", "owned-isolation-provenance.mjs", "prepare-test-db.sh", "reset-target-guard.mjs", "prod-drift.sh", "require-vars.sh", "verify-revision.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(repo, "ci/gitlab", file));
cpSync(path.join(root, "scripts/check-critical-rag-db.ts"), path.join(repo, "scripts/check-critical-rag-db.ts"));
mkdirSync(path.join(repo, "scripts/lib"), { recursive: true });
cpSync(path.join(root, "scripts/lib/is-main-module.mjs"), path.join(repo, "scripts/lib/is-main-module.mjs"));
cpSync(path.join(root, ".gitignore"), path.join(repo, ".gitignore"));
writeFileSync(path.join(repo, "package.json"), '{"type":"module"}\n');
const env = {
  PATH: `${bin}:${process.env.PATH}`, HOME: path.join(temp, "home"),
  REAL_TSX_LOADER: tsx, REAL_NODE: process.execPath, TRACE_FILE: path.join(temp, "trace.jsonl"),
  ATC_SUPABASE_CLI_VERSION: "2.50.5", CI_PIPELINE_SOURCE: "schedule", ATC_SCHEDULE_KIND: "nightly",
  CI_COMMIT_REF_PROTECTED: "true", CI_COMMIT_BRANCH: "trunk", CI_DEFAULT_BRANCH: "trunk",
  SUPABASE_TEST_DB_URL: "postgresql://postgres:fixture@db.zyxwvutsrqponmlkjihg.supabase.co:5432/main", SUPABASE_RAG_TEST_DB_URL: "postgresql://postgres:fixture@db.zyxwvutsrqponmlkjihh.supabase.co:5432/rag",
  NEXT_PUBLIC_SUPABASE_URL: "https://test.invalid", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service", APP_BASE_URL: "https://app.invalid",
  STRIPE_TEST_SECRET_KEY: "fixture-stripe", STRIPE_WEBHOOK_SECRET: "fixture-webhook",
  SUPABASE_PROD_DB_URL: "postgresql://prod.invalid/main", SUPABASE_RAG_PROD_DB_URL: "postgresql://prod.invalid/rag",
  // Names the shared RAG project (#685); the fixture's URLs above name two other projects.
  ATC_SHARED_RAG_PROJECT_REF: "abcdefghijklmnopqrst",
};
function run(command, args, overrides = {}, expected = 0) {
  const result = spawnSync(command, args, { cwd: repo, env: { ...env, ...overrides }, encoding: "utf8" });
  assert.equal(result.status, expected, `${command}: ${result.status}\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}
function trace() { return readFileSync(env.TRACE_FILE, "utf8").trim().split("\n").filter(Boolean).map(row => JSON.parse(row)); }
try {
  run("git", ["init", "-q"]); run("git", ["config", "user.name", "Fixture"]); run("git", ["config", "user.email", "fixture@example.invalid"]);
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Safe local consumer fixture"]);
  env.CI_COMMIT_SHA = run("git", ["rev-parse", "HEAD"]);
  cpSync(path.join(root, "ci/gitlab/test-provider-parity-pnpm.sh"), path.join(bin, "pnpm"));
  chmodSync(path.join(bin, "pnpm"), 0o755);

  // The real preflight CLI must retain decisions for both providers, without DB access.
  const main = { SUPABASE_DB_URL: env.SUPABASE_TEST_DB_URL, SUPABASE_RAG_DB_URL: env.SUPABASE_RAG_TEST_DB_URL };
  for (const outputName of ["GITHUB_OUTPUT", "CRITICAL_DB_OUTPUT"]) {
    const output = path.join(temp, outputName);
    run(process.execPath, ["--import", tsx, path.join(repo, "scripts/check-critical-rag-db.ts")], { ...main, [outputName]: output });
    assert.equal(readFileSync(output, "utf8"), "run_main_rls=true\nrun_rag_scope=true\n");
  }
  run(process.execPath, ["--import", tsx, path.join(repo, "scripts/check-critical-rag-db.ts")], main, 1);
  const absent = path.join(temp, "missing-rag");
  run(process.execPath, ["--import", tsx, path.join(repo, "scripts/check-critical-rag-db.ts")], { ...main, SUPABASE_RAG_DB_URL: "", CRITICAL_DB_OUTPUT: absent }, 1);
  assert.match(readFileSync(absent, "utf8"), /run_rag_scope=false/);

  for (const mode of ["focused", "nightly"]) {
    writeFileSync(env.TRACE_FILE, "");
    run("bash", ["ci/gitlab/database-isolation.sh", mode], mode === "focused" ? { CI_PIPELINE_SOURCE: "push" } : {});
    const calls = trace().map(row => row.args.join(" "));
    assert.equal(calls[0], "tsx scripts/check-critical-rag-db.ts");
    // WHERE a call runs is part of the isolation, not decoration: `supabase db push` applies the
    // migrations of whichever workspace its cwd holds, so a push launched from the wrong directory
    // would push main's migrations at the RAG database with every argument still looking correct.
    // Tie each push's directory to the database URL it targets; everything else is root orchestration.
    for (const row of trace()) {
      const push = row.args.includes("db") && row.args.includes("push");
      // Read the URL after its own flag rather than as the last argument: appending any later flag
      // to the push would otherwise compare the cwd against the wrong workspace and report a
      // correct directory as wrong, which sends the reader looking at the isolation, not the flag.
      let expected = repo;
      if (push) {
        assert.ok(row.args.includes("--db-url"), `pnpm ${row.args.join(" ")} has no --db-url to tie its cwd to`);
        const dbUrl = row.args[row.args.indexOf("--db-url") + 1];
        assert.ok(dbUrl, `pnpm ${row.args.join(" ")} ends at --db-url with no URL after it`);
        expected = path.join(repo, "apps", dbUrl.endsWith("/rag") ? "rag" : "main");
      }
      assert.equal(row.cwd, expected, `pnpm ${row.args.join(" ")} ran in ${row.cwd}`);
    }
    assert.equal(readFileSync(path.join(repo, "ci-receipts/isolation-preflight.env"), "utf8"), "run_main_rls=true\nrun_rag_scope=true\n");
    assert.equal(readFileSync(path.join(repo, "ci-receipts/database.sha"), "utf8"), `${env.CI_COMMIT_SHA}\n`);
    const resets = trace().filter(row => row.args[0] === "db:reset:ci");
    assert.deepEqual(resets.map(row => row.resetTarget), [env.SUPABASE_TEST_DB_URL, env.SUPABASE_RAG_TEST_DB_URL]);
    assert.ok(resets.every(row => row.confirmation === "true"));
    const seed = calls.indexOf("tsx scripts/seed-tier2-test.ts");
    if (mode === "focused") assert.equal(seed, -1);
    else {
      assert.ok(seed > calls.findIndex(command => command.startsWith("db:reset:ci -- --target=main")));
      assert.ok(seed > calls.findIndex(command => command.includes("db push") && command.endsWith("/main")));
      assert.ok(seed < calls.findIndex(command => command.startsWith("vitest run")));
      assert.ok(seed < calls.findIndex(command => command.includes("--outputFile=vitest-report.json")));
      assert.ok(seed < calls.findIndex(command => command.includes("--outputFile=rag-vitest-report.json")));
    }
  }
  for (const mutation of ["empty", "false", "duplicate"]) {
    writeFileSync(env.TRACE_FILE, "");
    run("bash", ["ci/gitlab/database-isolation.sh", "focused"], { CI_PIPELINE_SOURCE: "push", PREFLIGHT_MUTATION: mutation }, 1);
    assert.equal(trace().length, 1, "Unsafe preflight must block every ledger/reset/suite call");
    assert.ok(!existsSync(path.join(repo, "ci-receipts/database.sha")), "A stale success receipt must not survive");
  }
  // A release pipeline triggered by create_release_branch (source "pipeline") is trusted; the
  // same source on the default branch is not (#652).
  writeFileSync(env.TRACE_FILE, "");
  run("bash", ["ci/gitlab/database-isolation.sh", "focused"], { CI_PIPELINE_SOURCE: "pipeline", CI_COMMIT_BRANCH: "release/1.2.3" });
  assert.equal(trace()[0]?.args.join(" "), "tsx scripts/check-critical-rag-db.ts");
  writeFileSync(env.TRACE_FILE, "");
  run("bash", ["ci/gitlab/database-isolation.sh", "focused"], { CI_PIPELINE_SOURCE: "pipeline" }, 1);
  assert.equal(trace().length, 0, "a triggered default-branch run must not reach the database");
  writeFileSync(env.TRACE_FILE, "");
  run("bash", ["ci/gitlab/database-isolation.sh", "focused"], { CI_PIPELINE_SOURCE: "push", SUPABASE_RAG_TEST_DB_URL: " " }, 1);
  assert.equal(trace().length, 1, "Real missing-credential decision must block reset");
  for (const overrides of [
    { SEED_FAILURE: "true" },
    { FAIL_MATCH: "vitest run --reporter=default" },
    { FAIL_MATCH: "apps/main/test/integration/rls.test.ts" },
    { FAIL_MATCH: "check-migration-ledger.ts --target=main" },
    { SUPABASE_TEST_DB_URL: " " },
  ]) {
    writeFileSync(env.TRACE_FILE, "");
    run("bash", ["ci/gitlab/database-isolation.sh", "nightly"], overrides, 1);
    assert.ok(trace().some(row => row.args.includes("--outputFile=rag-vitest-report.json")), "Main failure must not suppress independently ready RAG suite");
    if (overrides.SEED_FAILURE) assert.ok(trace().some(row => row.args.includes("--outputFile=vitest-report.json")), "Seed failure must retain independent main-suite results");
    assert.ok(!existsSync(path.join(repo, "ci-receipts/database.sha")));
    const statuses = readFileSync(path.join(repo, "ci-receipts/nightly-status.tsv"), "utf8");
    assert.match(statuses, /rag_suite\t0/);
    assert.match(statuses, /\t(?:1|29|37|skipped:)/);
  }
  writeFileSync(env.TRACE_FILE, "");
  run("bash", ["ci/gitlab/database-isolation.sh", "nightly"], { SUPABASE_RAG_TEST_DB_URL: " " }, 1);
  assert.ok(trace().some(row => row.args.includes("--outputFile=vitest-report.json")), "Missing RAG readiness must not suppress prepared main suite");
  assert.ok(!trace().some(row => row.args.includes("--outputFile=rag-vitest-report.json")));
  writeFileSync(env.TRACE_FILE, "");
  run("bash", ["ci/gitlab/database-isolation.sh", "nightly"], { APP_BASE_URL: undefined, STRIPE_TEST_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined });
  assert.ok(trace().some(row => row.args.includes("--outputFile=vitest-report.json")));
  assert.ok(trace().some(row => row.args.includes("--outputFile=rag-vitest-report.json")));
  for (const fail of [undefined, "rls:check", "grants:check", "check:ledger-objects:main"]) {
    writeFileSync(env.TRACE_FILE, "");
    run("bash", ["ci/gitlab/prod-drift.sh"], { FAIL_MATCH: fail }, fail ? 1 : 0);
    assert.deepEqual(trace().map(row => row.args.join(" ")), ["rls:check", "grants:check", "check:ledger-objects:main"]);
    const statuses = readFileSync(path.join(repo, "ci-receipts/prod-drift-status.tsv"), "utf8");
    if (fail) assert.ok(statuses.includes(`${fail}\t29`));
  }
  // #685: the shared RAG database is never prepared, whichever target it is offered as, and no
  // remote URL is prepared under either target when nothing names the shared project. No command may run.
  const shared = `postgresql://postgres.${env.ATC_SHARED_RAG_PROJECT_REF}:fixture@aws-0-eu.pooler.supabase.com:5432/postgres`;
  for (const [target, overrides] of [
    ["rag", { SUPABASE_RAG_DB_URL: shared }], ["main", { SUPABASE_DB_URL: shared }],
    ["rag", { SUPABASE_RAG_DB_URL: env.SUPABASE_RAG_TEST_DB_URL, ATC_SHARED_RAG_PROJECT_REF: undefined }],
    ["main", { SUPABASE_DB_URL: env.SUPABASE_TEST_DB_URL, ATC_SHARED_RAG_PROJECT_REF: undefined }],
    ["main", { SUPABASE_DB_URL: shared, ATC_SHARED_RAG_PROJECT_REF: undefined }],
  ]) {
    writeFileSync(env.TRACE_FILE, "");
    const refused = spawnSync("bash", ["ci/gitlab/prepare-test-db.sh", target], { cwd: repo, env: { ...env, ...main, ...overrides }, encoding: "utf8" });
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /refusing to reset the (main|rag) database/);
    assert.doesNotMatch(refused.stdout + refused.stderr, /postgresql:\/\//);
    assert.equal(trace().length, 0, "a refused target must reach no ledger, reset or migration command");
  }
  console.log("OK: real provider-neutral preflight and orchestration; retained decisions, no-reset failure controls, nightly seed ordering, independent target outcomes and all production drift checks verified. No database commands executed.");
} finally { rmSync(temp, { recursive: true, force: true }); }
