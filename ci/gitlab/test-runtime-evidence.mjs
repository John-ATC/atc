import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { createRuntimeEvidence, observeOwnedContainers } from "./runtime-evidence.mjs";
import { createOwnedFinalizer } from "./owned-isolation-lifecycle.mjs";
import { counterDiagnosticLines } from "./owned-resource-bounds.mjs";
import { examinedCounts, runIsolationChecks } from "./isolation-checks.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const fixture = mkdtempSync(path.join(tmpdir(), "atc-runtime-evidence-"));
const sentinel = "UNSAFE_PRIVATE_SENTINEL\npostgres://private.invalid/credential\n-----BEGIN PRIVATE KEY-----";
let controls = 0;
const read = file => JSON.parse(readFileSync(path.join(fixture, "ci-receipts", file), "utf8"));
const noSecrets = value => {
  const serialized = JSON.stringify(value);
  for (const token of ["UNSAFE_PRIVATE_SENTINEL", "private.invalid", "BEGIN PRIVATE KEY", "Config.Env", "Password="])
    assert.ok(!serialized.includes(token), `Private value retained: ${token}`);
};
try {
  const evidence = createRuntimeEvidence(fixture, "owned-isolation", { CI_COMMIT_SHA: "a".repeat(40), CI_JOB_ID: "1234" });
  const launcher = readFileSync(path.join(root, "ci/gitlab/owned-isolation.mjs"), "utf8");
  const commandSource = launcher.slice(launcher.indexOf("function command("), launcher.indexOf("function dockerEnv("));
  const dockerSource = launcher.slice(launcher.indexOf("function docker(args"), launcher.indexOf("function privateEnv("));
  const execute = vm.runInNewContext(`${commandSource}\n${dockerSource}\ndocker`, {
    evidence, root: fixture, log: undefined, stage: "managed-postgres", temporary: fixture, path,
    dockerEnv: () => ({}), execFileSync: () => { throw Object.assign(new Error(sentinel), { status: 37, signal: "SIGTERM", stderr: sentinel, code: "UNSAFE_PRIVATE_SENTINEL" }); },
  });
  for (const [args, expected, options] of [
    [["run"], "postgres-create", { substage: "postgres-create" }],
    [["exec", "db", "pg_isready"], "postgres-readiness"],
    [["exec", "db", "psql"], "postgres-role-passwords"],
    [["pull"], "image-pull"], [["info"], "docker-info"], [["stop"], "auth-stop"], [["start"], "auth-start"],
    [["stop", "--time", "15", "atc-isolation-1-a-storage"], "storage-stop"], [["start", "atc-isolation-1-a-storage"], "storage-start"],
    [["stop", "--time", "15", "atc-isolation-1-a-auth"], "auth-stop"], [["run"], "storage-create", { substage: "storage-create" }],
  ]) {
    try { execute(args, options); assert.fail("Production command must propagate failure."); }
    catch (error) { assert.equal(error.runtimeDiagnostic.substage, expected); evidence.data.failure = error.runtimeDiagnostic; }
    evidence.write();
    const stored = read("owned-isolation-diagnostic.json");
    assert.equal(stored.failure.exitCode, 37); assert.equal(stored.failure.signal, "SIGTERM");
    assert.equal(stored.failure.code, "FAILED"); noSecrets(stored); controls++;
  }
  const readySource = launcher.slice(launcher.indexOf("async function ready("), launcher.indexOf("async function httpOk("));
  const ready = vm.runInNewContext(`${readySource}\nready`, { evidence, stage: "real-auth-schema", resources: { children: [] }, delay: async () => {} });
  for (const [name, substage] of [["gotrue", "auth-readiness"], ["storage", "storage-readiness"], ["rest-main", "rest-main-readiness"], ["rest-rag", "rest-rag-readiness"], ["main-provenance", "main-app-readiness"], ["rag", "rag-app-readiness"]]) {
    await assert.rejects(ready(name, async () => { throw new Error(sentinel); }, 2), error => {
      assert.equal(error.runtimeDiagnostic.substage, substage); evidence.data.failure = error.runtimeDiagnostic; return true;
    });
    evidence.write(); noSecrets(read("owned-isolation-diagnostic.json")); controls++;
  }
  const captureSource = launcher.slice(launcher.indexOf("function captureResources("), launcher.indexOf("function startApp("));
  const contextSource = launcher.slice(launcher.indexOf("const lifecycle = createOwnedFinalizer("), launcher.indexOf('for (const signal of ["SIGINT"'));
  for (const phase of ["baseline", "final"]) {
    const diagnostic = { source: "service", group: "cpu_stat", subkind: "arity" }, printed = [];
    const calls = [], resourceBounds = { capture(value) { calls.push(value); return { passed: false, evidence: { phase: value, diagnostic } }; } };
    const resourceContext = { hosted: false, evidence, stage: "managed-postgres", resourceBounds, resources: { containers: [], children: [] }, delay: async () => {},
      counterDiagnosticLines, console: { error: line => printed.push(line) },
      root: fixture, receiptOutput: "unused", status: {}, state: { successful: false }, docker() {}, run: "unused", log: undefined, temporary: undefined,
      observeOwnedContainers: () => [], createOwnedFinalizer: context => context };
    const wired = vm.runInNewContext(`${readySource}\n${captureSource}\n${contextSource}\n({ ready, lifecycle })`, resourceContext);
    if (phase === "baseline") await assert.rejects(wired.ready("managed-postgres", async () => true), error => error.code === "RESOURCE_BOUNDS");
    else assert.throws(() => wired.lifecycle.captureDiagnostics(), error => error.code === "RESOURCE_BOUNDS");
    // On a GitHub-hosted VM (#664) the proof is not taken at all, so its absence cannot fail the job.
    const unmeasured = vm.runInNewContext(`${readySource}\n${captureSource}\n({ ready })`, { ...resourceContext, hosted: true });
    const before = calls.length;
    await unmeasured.ready("managed-postgres", async () => true);
    assert.equal(calls.length, before);
    assert.deepEqual(calls, [phase], "Both production resource gates must collect through the owned helper."); controls++;
    assert.deepEqual(printed, [`DIAGNOSTIC: counter phase=${phase} source=service group=cpu_stat subkind=arity`],
      "The owned database consumer must print the closed-set counter classification of a rejected capture."); controls++;
    // Removing only the classification projection keeps the rejection but must be noticed.
    const unprojected = captureSource.replace("for (const line of counterDiagnosticLines(result?.evidence)) console.error(line);", "");
    assert.notEqual(unprojected, captureSource);
    const silent = [];
    const silentWired = vm.runInNewContext(`${readySource}\n${unprojected}\n${contextSource}\n({ ready, lifecycle })`, { ...resourceContext, console: { error: line => silent.push(line) } });
    if (phase === "baseline") await assert.rejects(silentWired.ready("managed-postgres", async () => true), error => error.code === "RESOURCE_BOUNDS");
    else assert.throws(() => silentWired.lifecycle.captureDiagnostics(), error => error.code === "RESOURCE_BOUNDS");
    assert.deepEqual(silent, [], "Without the projection nothing is printed, which the assertion above detects."); controls++;
    const revertedSource = phase === "baseline" ? readySource.replace('if (label === "managed-postgres") captureResources("baseline");', '') : contextSource.replace('if (resourceBounds) captureResources("final");', '');
    assert.notEqual(revertedSource, phase === "baseline" ? readySource : contextSource);
    const reverted = vm.runInNewContext(`${phase === "baseline" ? revertedSource : readySource}\n${captureSource}\n${phase === "final" ? revertedSource : contextSource}\n({ ready, lifecycle })`, { ...resourceContext });
    if (phase === "baseline") await assert.rejects(assert.rejects(reverted.ready("managed-postgres", async () => true)), /Missing expected rejection/);
    else assert.throws(() => assert.throws(() => reverted.lifecycle.captureDiagnostics()), /Missing expected exception/);
    controls++;
  }
  const run = "atc-isolation-1234-abcdef";
  const states = observeOwnedContainers({ containers: [`${run}-db`, `${run}-auth`, `${run}-rest-main`] }, run, args => {
    if (args.at(-1).endsWith("auth")) throw new Error(sentinel);
    return JSON.stringify({ owner: run, image: `sha256:${"b".repeat(64)}`, Config: { Env: [sentinel] }, state: { Status: "exited", Running: false, ExitCode: 137, OOMKilled: true, Error: sentinel, Health: { Status: "unhealthy", Log: [sentinel] } } });
  });
  assert.equal(states[0].state.exitCode, 137); assert.equal(states[0].state.oomKilled, true);
  assert.equal(states[1].observation, "unavailable"); assert.equal(states[1].state, null); noSecrets(states); controls++;
  assert.equal(observeOwnedContainers({ containers: [`${run}-db`] }, run, () => JSON.stringify({ owner: "foreign", state: { Error: sentinel } }))[0].observation, "ownership-mismatch"); controls++;
  evidence.data.ownedContainerState = states;
  evidence.data.extra = sentinel; evidence.data.commit = sentinel; evidence.data.active = { stage: sentinel, substage: sentinel };
  evidence.write(); noSecrets(read("owned-isolation-diagnostic.json")); controls++;
  for (const output of ["[main] no drift", "[main] no drift\n[rag] SKIPPED — missing", "[main] no drift\n[main] no drift\n[rag] no drift", "[main] RLS DRIFT DETECTED\n[rag] no drift"]) {
    const counts = examinedCounts("targets", output);
    assert.ok(!counts.observed || counts.skipped > 0 || counts.failed > 0, "Missing, duplicate, skipped or drifting database observations cannot pass."); controls++;
  }

  for (const fault of ["none", "capture", "write", "cleanup", "signal"]) {
    const receiptOutput = path.join(fixture, "ci-receipts/database.sha"), order = [];
    writeFileSync(receiptOutput, "a".repeat(40));
    const status = { passed: false, cleanup: false, commit: "a".repeat(40) }, state = { successful: true, stopping: false };
    const diagnostic = createRuntimeEvidence(fixture, "owned-isolation", {}); diagnostic.begin("mandatory-database-isolation", "database-checks");
    const finalize = createOwnedFinalizer({ root: fixture, receiptOutput, status, state, evidence: diagnostic,
      resources: { containers: [], children: [], servers: [], network: false, volume: false },
      temporary: path.join(fixture, "private-log"),
      captureDiagnostics() { order.push("capture"); if (fault === "capture") throw new Error(sentinel); },
    }, {
      delay: async () => {}, console: { log() {}, error() {} }, setExitCode() {}, exit() {},
      removeDocker() { order.push("docker"); return fault !== "cleanup"; },
      rmSync(filename, options) { if (filename.endsWith("private-log")) order.push("private-delete"); rmSync(filename, options); },
    });
    const realWrite = diagnostic.write;
    diagnostic.write = () => { order.push("write"); if (fault === "write") throw new Error(sentinel); realWrite(); };
    if (fault === "signal") finalize.interrupt("SIGTERM");
    await finalize.finalize();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(order.indexOf("write") < order.indexOf("docker"), "Diagnostic publication must precede destructive cleanup.");
    assert.ok(order.includes("private-delete"), "Diagnostic failure must not suppress private-log removal.");
    assert.equal(existsSync(receiptOutput), fault === "none"); noSecrets(status); controls++;
  }

  const bin = path.join(fixture, "bin"), privateDirectory = path.join(fixture, "private");
  mkdirSync(bin); mkdirSync(privateDirectory, { mode: 0o700 });
  writeFileSync(path.join(bin, "pnpm"), `#!${process.execPath}
const fs=require('node:fs'); const args=process.argv.slice(2), report=args.find(a=>a.startsWith('--outputFile='));
if(!report){process.stdout.write('[main] no drift\\n[rag] no drift\\n');process.exit(0);}
const file=report.slice('--outputFile='.length), selected=file.includes(process.env.FIXTURE_FAMILY||'never-match');
if(selected&&process.env.FIXTURE_MODE==='signal')process.kill(process.pid,'SIGTERM');
if(selected&&process.env.FIXTURE_MODE==='missing')process.exit(0);
if(selected&&process.env.FIXTURE_MODE==='malformed'){fs.writeFileSync(file,'{');process.exit(0);}
if(selected&&process.env.FIXTURE_MODE==='oversized'){fs.writeFileSync(file,'');fs.truncateSync(file,32*1024*1024+1);process.exit(0);}
const status=selected&&process.env.FIXTURE_MODE==='skip'?'pending':selected&&process.env.FIXTURE_MODE==='failure'?'failed':'passed';
const rows=selected&&process.env.FIXTURE_MODE==='zero'?[]:[{status,title:${JSON.stringify(sentinel)},failureMessages:[${JSON.stringify(sentinel)}]}];
fs.writeFileSync(file,JSON.stringify({success:status!=='failed',numTotalTests:rows.length,numPassedTests:rows.filter(r=>r.status==='passed').length,numFailedTests:rows.filter(r=>r.status==='failed').length,testResults:[{assertionResults:rows}]}));
process.exit(status==='failed'?19:0);
`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, ATC_OWNED_EVIDENCE_DIR: privateDirectory };
  assert.equal(await runIsolationChecks(fixture, env), true);
  let families = read("isolation-families.json");
  assert.equal(families.families.length, 7); assert.ok(families.families.every(row => row.attempted && row.completed && row.accepted)); noSecrets(families); controls++;
  for (const mode of ["skip", "zero", "missing", "malformed", "oversized", "failure", "signal"]) {
    assert.equal(await runIsolationChecks(fixture, { ...env, FIXTURE_FAMILY: "ledger-objects", FIXTURE_MODE: mode }), false);
    families = read("isolation-families.json");
    assert.ok(families.families.slice(0, 5).every(row => row.accepted));
    assert.equal(families.families[5].accepted, false); assert.equal(families.families[6].attempted, false);
    assert.equal(families.passed, false); noSecrets(families); controls++;
  }
  assert.deepEqual((await import("node:fs")).readdirSync(privateDirectory), [], "Raw reports must be removed after bounded counts are persisted.");

  // The unchanged assertions must detect removal at the producer, not only malformed fixture data.
  const mutants = path.join(fixture, "mutants"); mkdirSync(mutants);
  copyFileSync(path.join(root, "ci/gitlab/runtime-evidence.mjs"), path.join(mutants, "runtime-evidence.mjs"));
  const checks = readFileSync(path.join(root, "ci/gitlab/isolation-checks.mjs"), "utf8");
  writeFileSync(path.join(mutants, "isolation-checks.mjs"), checks.replace('&& row.counts.examined > 0 && row.counts.skipped === 0 && row.counts.failed === 0', '&& row.counts.failed === 0'));
  const mutated = await import(pathToFileURL(path.join(mutants, "isolation-checks.mjs")).href);
  assert.equal(await mutated.runIsolationChecks(fixture, { ...env, FIXTURE_FAMILY: "ledger-objects", FIXTURE_MODE: "skip" }), true, "Removing the examined/skipped guard must reproduce false family acceptance."); controls++;
  const disabledCommand = commandSource.replace('if (!diagnostic) error.runtimeDiagnostic = evidence.end(error);', '');
  const withoutCapture = vm.runInNewContext(`${disabledCommand}\ncommand`, { evidence, root: fixture, log: undefined, stage: "managed-postgres", execFileSync: () => { throw Object.assign(new Error(sentinel), { status: 37 }); } });
  assert.throws(() => {
    try { withoutCapture("docker", [], { substage: "postgres-create" }); } catch (error) { assert.ok(error.runtimeDiagnostic, "Missing production failure capture"); }
  }, /Missing production failure capture/); controls++;
  writeFileSync(path.join(mutants, "owned-isolation-lifecycle.mjs"), readFileSync(path.join(root, "ci/gitlab/owned-isolation-lifecycle.mjs"), "utf8")
    .replace('await attempt("diagnostic-publication", () => context.evidence?.write());', ''));
  const revertedLifecycle = await import(pathToFileURL(path.join(mutants, "owned-isolation-lifecycle.mjs")).href);
  const ordering = [];
  const reverted = revertedLifecycle.createOwnedFinalizer({ root: fixture, resources: { containers: [], children: [], servers: [] },
    receiptOutput: path.join(fixture, "ci-receipts/database.sha"), status: {}, state: { successful: false },
    evidence: { data: {}, write() { ordering.push("write"); } },
  }, { delay: async () => {}, removeDocker() { ordering.push("docker"); return true; }, setExitCode() {}, console: { log() {}, error() {} } });
  await reverted.finalize();
  assert.throws(() => assert.ok(ordering.indexOf("write") < ordering.indexOf("docker"), "Diagnostic publication must precede destructive cleanup."), /Diagnostic publication must precede/); controls++;
  // Every label the consumer scripts pass must be one the helper accepts, and a whole run must keep
  // every row: an unlisted label ends the job at that step, which no partial fixture shows.
  const labels = [...readFileSync(path.join(root, "ci/gitlab/database-isolation.sh"), "utf8").matchAll(/^\s*step ([a-z-]+) /gm)].map(match => match[1]);
  const perTarget = [...readFileSync(path.join(root, "ci/gitlab/prepare-test-db.sh"), "utf8").matchAll(/step "([a-z]+)-\$target"/g)].map(match => match[1]);
  const sequence = [...labels.slice(0, labels.indexOf("critical-decisions") + 1), ...["main", "rag"].flatMap(target => perTarget.map(label => `${label}-${target}`)),
    ...labels.slice(labels.indexOf("critical-decisions") + 1)];
  assert.equal(sequence.length, 12);
  const whole = path.join(fixture, "whole/ci/gitlab"); mkdirSync(whole, { recursive: true });
  for (const name of ["isolation-step.mjs", "runtime-evidence.mjs"]) copyFileSync(path.join(root, "ci/gitlab", name), path.join(whole, name));
  for (const label of sequence) {
    assert.equal(spawnSync(process.execPath, [path.join(whole, "isolation-step.mjs"), label, process.execPath, "-e", ""], { env: { PATH: process.env.PATH, ATC_OWNED_ISOLATION: "true" } }).status, 0, `The helper must accept ${label}.`);
  }
  assert.deepEqual(JSON.parse(readFileSync(path.join(fixture, "whole/ci-receipts/isolation-preparation.json"), "utf8")).steps.map(row => row.substage), sequence); controls++;
  const entry = path.join(fixture, "ci/gitlab"); mkdirSync(entry, { recursive: true });
  copyFileSync(path.join(root, "ci/gitlab/isolation-step.mjs"), path.join(entry, "isolation-step.mjs"));
  copyFileSync(path.join(root, "ci/gitlab/runtime-evidence.mjs"), path.join(entry, "runtime-evidence.mjs"));
  const preparation = spawnSync(process.execPath, [path.join(entry, "isolation-step.mjs"), "reset-main", process.execPath, "-e", "process.exit(23)"], { env: { PATH: process.env.PATH, ATC_OWNED_ISOLATION: "true" } });
  assert.equal(preparation.status, 23); assert.equal(read("isolation-preparation.json").steps.at(-1).substage, "reset-main"); controls++;
  const preparationBaseline = read("isolation-preparation.json");
  const runtimeBaseline = createRuntimeEvidence(fixture, "e2e-local", {});
  runtimeBaseline.begin("postgres-readiness");
  runtimeBaseline.data.failure = runtimeBaseline.end({ status: 1, signal: "SIGTERM", code: "FAILED" });
  runtimeBaseline.data.ownedContainerState = states;
  runtimeBaseline.data.ownedProcessState = [{ family: "main", exitCode: 1, signal: "SIGTERM" }];
  runtimeBaseline.write();
  const runtimeSaved = read("e2e-local-diagnostic.json");
  const marker = path.join(fixture, "unexpected-preparation-command");
  const persistedRoutes = [
    { module: "runtime-evidence.mjs", file: "e2e-local-diagnostic.json", baseline: runtimeSaved, args: ["begin", "postgres-create"], env: { PATH: process.env.PATH } },
    { module: "isolation-step.mjs", file: "isolation-preparation.json", baseline: preparationBaseline, args: ["bindings-before", process.execPath, "-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`], env: { PATH: process.env.PATH, ATC_OWNED_ISOLATION: "true" } },
  ];
  function runSavedArtifact(route, payload) {
    const filename = path.join(fixture, "ci-receipts", route.file);
    rmSync(marker, { force: true });
    writeFileSync(filename, typeof payload === "string" ? payload : JSON.stringify(payload));
    const result = spawnSync(process.execPath, [path.join(route.entry ?? entry, route.module), ...route.args], { env: route.env, encoding: "utf8", timeout: 5000 });
    return { result, retained: existsSync(filename) ? readFileSync(filename, "utf8") : "" };
  }
  function rejectSavedArtifact(route, payload) {
    const { result, retained } = runSavedArtifact(route, payload);
    assert.equal(result.status, 1, "Malformed saved evidence must fail the actual CLI.");
    assert.ok(!existsSync(marker), "Invalid preparation evidence must fail before its command.");
    noSecrets(retained); noSecrets(`${result.stdout}${result.stderr}`);
    if (retained) {
      const safe = JSON.parse(retained);
      assert.equal(route.module === "runtime-evidence.mjs" ? safe.failure.code : safe.code, "EVIDENCE_UNAVAILABLE");
      if (route.module === "runtime-evidence.mjs") { assert.equal(safe.passed, false); assert.equal(safe.cleanup, false); }
    }
  }
  for (const route of persistedRoutes) {
    const paths = [];
    function leaves(value, prefix = []) {
      if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) leaves(item, [...prefix, key]);
      else paths.push(prefix);
    }
    leaves(route.baseline);
    for (const keys of paths) {
      const payload = structuredClone(route.baseline);
      let target = payload;
      for (const key of keys.slice(0, -1)) target = target[key];
      target[keys.at(-1)] = sentinel;
      try { rejectSavedArtifact(route, payload); }
      catch (error) { throw new Error(`${route.module}:${keys.join(".")}: invalid saved leaf was accepted`, { cause: error }); }
      controls++;
    }
    for (const payload of [null, [], { extra: sentinel }, `{"extra":${JSON.stringify(sentinel)}`, JSON.stringify({ extra: sentinel, oversized: "x".repeat(131073) })]) {
      rejectSavedArtifact(route, payload); controls++;
    }
    for (const collection of route.module === "runtime-evidence.mjs" ? ["events", "ownedContainerState", "ownedProcessState"] : ["steps"]) {
      for (const value of [null, sentinel, {}, [null]]) {
        rejectSavedArtifact(route, { ...route.baseline, [collection]: value }); controls++;
      }
    }
  }
  const runtimeProduction = readFileSync(path.join(entry, "runtime-evidence.mjs"), "utf8");
  const preparationProduction = readFileSync(path.join(entry, "isolation-step.mjs"), "utf8");
  const alias = path.join(fixture, "aliased-ci"); symlinkSync(entry, alias, "dir");
  const aliasedRoute = { ...persistedRoutes[0], entry: alias };
  rejectSavedArtifact(aliasedRoute, { ...runtimeSaved, schema: sentinel }); controls++;
  writeFileSync(path.join(entry, "runtime-evidence.mjs"), runtimeProduction.replace('pathToFileURL(realpathSync(process.argv[1]))', 'pathToFileURL(process.argv[1])'));
  assert.throws(() => rejectSavedArtifact(aliasedRoute, { ...runtimeSaved, schema: sentinel }), /Malformed saved evidence must fail/, "Reverting canonical CLI identity must expose the silently skipped consumer."); controls++;
  writeFileSync(path.join(entry, "runtime-evidence.mjs"), runtimeProduction.replace("      rejected.write();", "      void rejected;"));
  assert.throws(() => rejectSavedArtifact(persistedRoutes[0], { ...runtimeSaved, events: sentinel }), /Private value retained/, "Removing failed-artifact retirement must expose the retained sentinel."); controls++;
  writeFileSync(path.join(entry, "runtime-evidence.mjs"), runtimeProduction.replace('evidence.restore(readEvidence(filename))', 'Object.assign(evidence.data, readEvidence(filename))'));
  const badRuntime = structuredClone(runtimeSaved); badRuntime.ownedContainerState[0].state.imageId = sentinel;
  assert.throws(() => rejectSavedArtifact(persistedRoutes[0], badRuntime), /Malformed saved evidence must fail/, "Removing typed restoration must fail the unchanged CLI rejection assertion."); controls++;
  writeFileSync(path.join(entry, "runtime-evidence.mjs"), runtimeProduction);
  writeFileSync(path.join(entry, "isolation-step.mjs"), preparationProduction.replace('atomicEvidence(filename, { schema: 1, steps: [], status: "rejected", code: "EVIDENCE_UNAVAILABLE" });', 'void filename;'));
  assert.throws(() => rejectSavedArtifact(persistedRoutes[1], { schema: 1, steps: sentinel }), /Private value retained/); controls++;
  writeFileSync(path.join(entry, "isolation-step.mjs"), preparationProduction.replace('  if (!isDeepStrictEqual({ schema: 1, steps: verified }, previous)) throw new Error("Invalid saved preparation evidence.");', ''));
  const badPreparation = structuredClone(preparationBaseline); badPreparation.steps[0].signal = sentinel;
  assert.throws(() => rejectSavedArtifact(persistedRoutes[1], badPreparation), /Malformed saved evidence must fail/); controls++;
  writeFileSync(path.join(entry, "isolation-step.mjs"), preparationProduction);
  for (const name of ["owned-isolation-bindings.mjs", "owned-isolation-config.mjs", "owned-isolation-provenance.mjs", "isolation-checks.mjs"])
    copyFileSync(path.join(root, "ci/gitlab", name), path.join(entry, name));
  for (const [name, args, error] of [
    ["owned-isolation-bindings.mjs", ["--assert"], "ERROR: owned isolation binding or schema reload failed."],
    ["owned-isolation-bindings.mjs", ["--reload"], "ERROR: owned isolation binding or schema reload failed."],
    ["isolation-checks.mjs", [], "ERROR: required isolation family evidence is incomplete."],
  ]) {
    const filename = path.join(entry, name), production = readFileSync(filename, "utf8");
    const invoke = executable => {
      const result = spawnSync(process.execPath, [executable, ...args], { env: { PATH: process.env.PATH }, encoding: "utf8", timeout: 5000 });
      assert.equal(result.status, 1, "Missing bindings must execute the mandatory CLI and fail closed.");
      assert.equal(result.stderr.trim(), error); assert.equal(result.stdout, ""); noSecrets(result.stderr);
    };
    invoke(realpathSync(filename)); controls++;
    invoke(path.join(alias, name)); controls++;
    const reverted = production.replace('pathToFileURL(realpathSync(process.argv[1]))', 'pathToFileURL(process.argv[1])');
    assert.notEqual(reverted, production);
    writeFileSync(filename, reverted);
    assert.throws(() => invoke(path.join(alias, name)), /Missing bindings must execute/, "Reverting canonical identity must reproduce the silently skipped mandatory consumer."); controls++;
    invoke(realpathSync(filename));
    writeFileSync(filename, production);
  }
  const modes = [
    { flags: [], env: {} },
    { flags: ["--preserve-symlinks-main"], env: {} },
    { flags: [], env: { NODE_OPTIONS: "--preserve-symlinks-main" } },
    { flags: ["--preserve-symlinks-main", "--preserve-symlinks"], env: {} },
    { flags: [], env: { NODE_OPTIONS: "--preserve-symlinks-main --preserve-symlinks" } },
  ];
  const rootProbe = path.join(fixture, "root-probe.json"), receipt = path.join(fixture, "root-receipt.json");
  const preservedAlias = path.join(fixture, "path aliases # %", "ci/gitlab");
  mkdirSync(path.dirname(preservedAlias), { recursive: true }); symlinkSync(entry, preservedAlias, "dir");
  writeFileSync(receipt, JSON.stringify({ schema: 1, root: realpathSync(fixture) }), { mode: 0o600 });
  writeFileSync(path.join(bin, "bash"), `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ROOT_PROBE, JSON.stringify({ cwd: process.cwd(), script: process.argv[2] })); process.exit(73);\n`, { mode: 0o755 });
  for (const [name, args, error, artifact] of [
    ["runtime-evidence.mjs", ["unsupported"], "ERROR: runtime diagnostic evidence could not be persisted.", "e2e-local-diagnostic.json"],
    ["owned-isolation-bindings.mjs", ["--assert"], "ERROR: owned isolation binding or schema reload failed.", null],
    ["owned-isolation-bindings.mjs", ["--reload"], "ERROR: owned isolation binding or schema reload failed.", null],
    ["isolation-checks.mjs", [], "ERROR: required isolation family evidence is incomplete.", "isolation-families.json"],
  ]) {
    const filename = path.join(entry, name), production = readFileSync(filename, "utf8");
    const sibling = path.join(entry, `alias-${args[0] ?? "checks"}-${name}`), external = path.join(fixture, `alias-${args[0] ?? "checks"}-${name}`);
    symlinkSync(filename, sibling); symlinkSync(filename, external);
    const paths = [realpathSync(filename), path.join(preservedAlias, name), sibling, external];
    const destination = artifact && path.join(fixture, "ci-receipts", artifact);
    const invoke = (executable, mode, probe = false, imported = false) => {
      if (destination) rmSync(destination, { force: true });
      rmSync(rootProbe, { force: true });
      const command = imported ? ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(executable).href)});`] : [executable, ...(probe && name === "runtime-evidence.mjs" ? ["init"] : args)];
      const result = spawnSync(process.execPath, [...mode.flags, ...command], { encoding: "utf8", timeout: 5000,
        env: { PATH: bin, ...mode.env, ...(probe ? { ATC_OWNED_ISOLATION: "true", ATC_OWNED_RUNTIME_RECEIPT: receipt, ROOT_PROBE: rootProbe } : {}) } });
      assert.equal(result.error, undefined); assert.equal(result.stdout, ""); noSecrets(result.stderr);
      const preserved = mode.flags.includes("--preserve-symlinks-main") || Boolean(mode.env.NODE_OPTIONS);
      const preservedImport = mode.flags.includes("--preserve-symlinks") || mode.env.NODE_OPTIONS?.split(/\s+/).includes("--preserve-symlinks");
      const unresolved = executable === external && name !== "runtime-evidence.mjs" && (imported ? preservedImport : preserved);
      assert.equal(result.status, unresolved || !imported && !(probe && name === "runtime-evidence.mjs") ? 1 : 0, "Every CLI identity mode must execute or fail closed; imports must stay inert.");
      if (unresolved) assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/, "External preserved file aliases without adjacent dependencies are explicitly unsupported.");
      else if (imported || probe && name === "runtime-evidence.mjs") assert.equal(result.stderr, "");
      else assert.equal(result.stderr.trim(), error);
      if (!unresolved && probe && !imported) {
        if (destination) assert.ok(existsSync(destination), "CLI evidence must use the canonical checkout root.");
        else assert.deepEqual(JSON.parse(readFileSync(rootProbe, "utf8")), { cwd: realpathSync(fixture), script: path.join(realpathSync(fixture), "ci/gitlab/assert-git-metadata.sh") }, "Binding provenance must use the canonical checkout root.");
      }
      if (imported) { if (destination) assert.ok(!existsSync(destination)); assert.ok(!existsSync(rootProbe)); }
    };
    for (const mode of modes) for (const executable of paths) {
      invoke(executable, mode); invoke(executable, mode, true); invoke(executable, mode, false, true); controls += 3;
    }
    for (const [old, replacement, probe] of [
      ['moduleUrl.href ===', 'import.meta.url ===', false],
      ['path.dirname(fileURLToPath(moduleUrl))', 'import.meta.dirname', true],
    ]) {
      assert.ok(production.includes(old)); writeFileSync(filename, production.replace(old, replacement));
      assert.throws(() => invoke(path.join(preservedAlias, name), modes[1], probe), /Every CLI identity|canonical checkout|ENOENT/, "Reverting module identity or root canonicalization must fail unchanged CLI controls."); controls++;
      writeFileSync(filename, production);
    }
    writeFileSync(filename, production.replace('if (process.argv[1] &&', 'if (true || process.argv[1] &&'));
    assert.throws(() => invoke(realpathSync(filename), modes[0], false, true), /Every CLI identity/, "Removing the main-entry guard must fail the inert-import assertion."); controls++;
    writeFileSync(filename, production);
  }
  for (const name of ["isolation-step.mjs", "owned-isolation.mjs", "verify-gitleaks-exceptions.mjs", "owned-isolation-lifecycle.mjs", "owned-isolation-gateway.mjs", "owned-resource-bounds.mjs"])
    copyFileSync(path.join(root, "ci/gitlab", name), path.join(entry, name));
  const preparationChild = path.join(fixture, "preparation-child");
  const artifactNames = ["isolation-preparation.json", "isolation-families.json", "owned-isolation-diagnostic.json", "owned-isolation.json"];
  const misplacedRoot = path.resolve(preservedAlias, "../..");
  for (const name of ["isolation-step.mjs", "owned-isolation.mjs", "verify-gitleaks-exceptions.mjs"]) {
    const filename = path.join(entry, name), production = readFileSync(filename, "utf8");
    const sibling = path.join(entry, `root-alias-${name}`), external = path.join(fixture, `root-alias-${name}`);
    symlinkSync(filename, sibling); symlinkSync(filename, external);
    const invoke = (executable, mode, outcome = 0) => {
      for (const directory of [fixture, misplacedRoot]) for (const artifact of artifactNames)
        rmSync(path.join(directory, "ci-receipts", artifact), { force: true });
      rmSync(rootProbe, { force: true }); rmSync(preparationChild, { force: true });
      const args = name === "isolation-step.mjs" ? [outcome === "invalid" ? "unsupported" : "reset-main", process.execPath, "-e",
        `require('node:fs').writeFileSync(process.env.PREPARATION_CHILD, 'executed');process.exit(${outcome === "invalid" ? 0 : outcome});`] : [];
      const result = spawnSync(process.execPath, [...mode.flags, executable, ...args], { cwd: fixture, encoding: "utf8", timeout: 5000, maxBuffer: 131072,
        env: { PATH: bin, ROOT_PROBE: rootProbe, PREPARATION_CHILD: preparationChild, ATC_OWNED_ISOLATION: "true", ...mode.env } });
      const preserved = mode.flags.includes("--preserve-symlinks-main") || Boolean(mode.env.NODE_OPTIONS);
      const unresolved = executable === external && name !== "verify-gitleaks-exceptions.mjs" && preserved;
      assert.equal(result.error, undefined); assert.equal(result.stdout, ""); noSecrets(result.stderr);
      assert.equal(result.status, !unresolved && name === "isolation-step.mjs" && outcome !== "invalid" ? outcome : 1, "Root-sensitive CLIs must preserve success and failure outcomes.");
      if (unresolved) assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/);
      else if (name === "isolation-step.mjs") {
        const destination = path.join(fixture, "ci-receipts/isolation-preparation.json");
        assert.ok(existsSync(destination), "Preparation evidence must use the canonical checkout root.");
        const saved = JSON.parse(readFileSync(destination, "utf8")); noSecrets(saved);
        if (outcome === "invalid") { assert.equal(saved.status, "rejected"); assert.equal(saved.code, "EVIDENCE_UNAVAILABLE"); }
        else { assert.equal(saved.steps.at(-1).completed, true); assert.equal(saved.steps.at(-1).exitCode, outcome); }
      } else {
        assert.deepEqual(JSON.parse(readFileSync(rootProbe, "utf8")), { cwd: realpathSync(fixture), script: path.join(realpathSync(fixture), "ci/gitlab/assert-git-metadata.sh") }, "Source preflight must use the canonical checkout root.");
        if (name === "owned-isolation.mjs") {
          for (const artifact of artifactNames) assert.ok(existsSync(path.join(fixture, "ci-receipts", artifact)), "Owned failure artifacts must use the canonical checkout root.");
          const saved = read("owned-isolation.json"); assert.equal(saved.passed, false); assert.equal(saved.cleanup, true); noSecrets(saved);
        }
      }
      assert.equal(existsSync(preparationChild), !unresolved && name === "isolation-step.mjs" && outcome !== "invalid", "Invalid preparation must not execute its child.");
      for (const artifact of artifactNames) assert.ok(!existsSync(path.join(misplacedRoot, "ci-receipts", artifact)), "No receipt may escape the canonical checkout root.");
    };
    for (const mode of modes) for (const executable of [realpathSync(filename), path.join(preservedAlias, name), sibling, external]) {
      for (const outcome of name === "isolation-step.mjs" ? [0, 23, "invalid"] : [0]) { invoke(executable, mode, outcome); controls++; }
    }
    const old = 'realpathSync(fileURLToPath(import.meta.url))'; assert.ok(production.includes(old));
    writeFileSync(filename, production.replace(old, 'fileURLToPath(import.meta.url)'));
    assert.throws(() => invoke(path.join(preservedAlias, name), modes[1]), /canonical checkout/, "Reverting any sibling root must fail the actual CLI artifact/provenance control."); controls++;
    writeFileSync(filename, production);
  }
  const ci = JSON.parse(spawnSync("ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: true))", path.join(root, ".gitlab-ci.yml")], { encoding: "utf8" }).stdout);
  for (const [job, files] of [["database_isolation", ["owned-isolation-diagnostic.json", "owned-resource-bounds.json", "isolation-families.json", "isolation-preparation.json"]], ["e2e_local", ["e2e-local-diagnostic.json", "owned-resource-bounds-e2e.json"]]]) {
    assert.equal(ci[job].artifacts.when, "always");
    for (const file of files) assert.ok(ci[job].artifacts.paths.includes(`ci-receipts/${file}`), `Required diagnostic artifact omitted: ${file}`);
    controls++;
  }
  console.log(`OK: ${controls} runtime evidence controls; closed-schema redaction, production command/readiness failures, pre-cleanup persistence, seven family outcomes, skipped/zero/missing/signal failures, and producer reversions.`);
} finally { rmSync(fixture, { recursive: true, force: true }); }
