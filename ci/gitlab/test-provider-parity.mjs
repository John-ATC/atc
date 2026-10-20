#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
for (const file of ["assert-git-metadata.sh", "assert-protected-integration-ref.sh", "database-isolation.sh", "nightly-tests.sh", "owned-isolation-provenance.mjs", "prepare-test-db.sh", "prod-drift.sh", "require-vars.sh", "verify-revision.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(repo, "ci/gitlab", file));
cpSync(path.join(root, "scripts/check-critical-rag-db.ts"), path.join(repo, "scripts/check-critical-rag-db.ts"));
mkdirSync(path.join(repo, "scripts/lib"), { recursive: true });
cpSync(path.join(root, "scripts/lib/is-main-module.mjs"), path.join(repo, "scripts/lib/is-main-module.mjs"));
cpSync(path.join(root, ".gitignore"), path.join(repo, ".gitignore"));
writeFileSync(path.join(repo, "package.json"), '{"type":"module"}\n');
const env = {
  PATH: `${bin}:${process.env.PATH}`, HOME: path.join(temp, "home"),
  REAL_TSX_LOADER: tsx, TRACE_FILE: path.join(temp, "trace.jsonl"),
  ATC_SUPABASE_CLI_VERSION: "2.50.5", CI_PIPELINE_SOURCE: "schedule", ATC_SCHEDULE_KIND: "nightly",
  CI_COMMIT_REF_PROTECTED: "true", CI_COMMIT_BRANCH: "trunk", CI_DEFAULT_BRANCH: "trunk",
  SUPABASE_TEST_DB_URL: "postgresql://test.invalid/main", SUPABASE_RAG_TEST_DB_URL: "postgresql://test.invalid/rag",
  NEXT_PUBLIC_SUPABASE_URL: "https://test.invalid", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service", APP_BASE_URL: "https://app.invalid",
  STRIPE_TEST_SECRET_KEY: "fixture-stripe", STRIPE_WEBHOOK_SECRET: "fixture-webhook",
  SUPABASE_PROD_DB_URL: "postgresql://prod.invalid/main", SUPABASE_RAG_PROD_DB_URL: "postgresql://prod.invalid/rag",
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
  writeFileSync(path.join(bin, "pnpm"), `#!${process.execPath}
const fs=require('node:fs'),{spawnSync}=require('node:child_process');
const args=process.argv.slice(2);
fs.appendFileSync(process.env.TRACE_FILE,JSON.stringify({args,cwd:process.cwd(),resetTarget:process.env.RESET_TARGET_DB_URL,confirmation:process.env.CONFIRM_TEST_DB_RESET})+'\\n');
if(args[0]==='tsx' && args[1]==='scripts/check-critical-rag-db.ts'){
 if(process.env.PREFLIGHT_MUTATION==='empty') process.exit(0);
 const r=spawnSync(process.execPath,['--import',process.env.REAL_TSX_LOADER,...args.slice(1)],{env:process.env,stdio:'inherit'});
 if(r.status!==0)process.exit(r.status??1);
 if(process.env.PREFLIGHT_MUTATION==='false')fs.writeFileSync(process.env.CRITICAL_DB_OUTPUT,'run_main_rls=true\\nrun_rag_scope=false\\n');
 if(process.env.PREFLIGHT_MUTATION==='duplicate')fs.appendFileSync(process.env.CRITICAL_DB_OUTPUT,'run_rag_scope=true\\n');
}else if(args[0]==='tsx' && args[1]==='scripts/seed-tier2-test.ts' && process.env.SEED_FAILURE==='true') process.exit(37);
if(process.env.FAIL_MATCH && args.join(' ').includes(process.env.FAIL_MATCH))process.exit(29);
`, { mode: 0o755 });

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
  console.log("OK: real provider-neutral preflight and orchestration; retained decisions, no-reset failure controls, nightly seed ordering, independent target outcomes and all production drift checks verified. No database commands executed.");
} finally { rmSync(temp, { recursive: true, force: true }); }
