import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createOwnedFinalizer, liveGroupMembers, retainOwnedReceipt } from "./owned-isolation-lifecycle.mjs";

const failure = () => Object.assign(new Error("controlled cleanup failure"), { code: "EIO" });
const fixtures = mkdtempSync(path.join(tmpdir(), "atc-owned-cleanup-"));
let controls = 0;

async function scenario(fault, signalMode) {
  const root = path.join(fixtures, `${fault}-${signalMode ?? "normal"}`);
  mkdirSync(path.join(root, "ci-receipts"), { recursive: true });
  const receiptOutput = path.join(root, "ci-receipts/database.sha");
  const statusFile = path.join(root, "ci-receipts/owned-isolation.json");
  const commit = "a".repeat(40);
  writeFileSync(receiptOutput, commit + "\n");
  const calls = [], signals = new Map();
  let release, retireCalls = 0, statusWrites = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const status = { schema: 1, commit, passed: false, cleanup: false };
  const ctx = {
    root, path, receiptOutput, status, successful: fault !== "suite-failed", run: "owned-fixture", log: 17,
    temporary: path.join(root, "private-runtime"), console: { log() {}, error() {} },
    resources: { children: [{ pid: 123 }, { pid: 456 }], servers: [], containers: ["owned-fixture-db"], network: true, volume: true },
    process: {
      once(name, handler) { signals.set(name, handler); },
      kill(pid, signal) {
        assert.ok([-123, -456].includes(pid), "Only registered process groups may be signaled.");
        calls.push(`process:${pid}:${signal}`);
        if ((fault === "process-term" && signal === "SIGTERM") || (fault === "process-kill" && signal === "SIGKILL") || (fault === "process-probe" && signal === 0)) throw failure();
        if (signal === 0 && !["process-remains", "process-zombies", "process-table-unreadable"].includes(fault)) throw Object.assign(new Error("gone"), { code: "ESRCH" });
      },
      exit(code) { calls.push(`exit:${code}`); }, exitCode: undefined,
    },
    async delay() {
      if (fault === "process-settle") throw failure();
      if (signalMode === "pending") await pending;
    },
    setTimeout(callback, milliseconds) { assert.equal(milliseconds, 5000); return setTimeout(callback, 5); }, clearTimeout,
    docker() { throw new Error("Real Docker is forbidden in this proof."); },
    removeOwnedDockerResources() {
      calls.push("docker");
      if (fault === "docker-throw") throw failure();
      return fault !== "docker-reject";
    },
    closeSync(fd) { assert.equal(fd, 17); calls.push("log"); if (fault === "log-close") throw failure(); },
    rmSync(file, options) {
      calls.push(file === receiptOutput ? "receipt-remove" : "private-files");
      if (fault === "private-files" && file === ctx.temporary) throw failure();
      return rmSync(file, options);
    },
    retainOwnedReceipt(passed, cleaned, file) {
      if (passed === true && cleaned === true) return true;
      retireCalls++;
      if (fault === "receipt-remove-once" && retireCalls === 1) throw failure();
      calls.push("receipt-remove");
      return retainOwnedReceipt(passed, cleaned, file);
    },
    mkdirSync(file, options) { if (fault === "status-directory") throw failure(); return mkdirSync(file, options); },
    writeFileSync(file, value, options) {
      if (file === statusFile) {
        statusWrites++;
        if (fault === "status-write" || (fault === "status-write-once" && statusWrites === 1)) throw failure();
      }
      writeFileSync(file, value, options);
      if (file === receiptOutput && fault === "receipt-write") throw failure();
    },
  };
  for (const index of [0, 1]) ctx.resources.servers.push({
    closeAllConnections() { calls.push(`gateway:${index}:connections`); if (fault === `gateway-${index}-connections`) throw failure(); },
    close(callback) {
      calls.push(`gateway:${index}:close`);
      if (fault === "gateway-close") throw failure();
      if (fault === "gateway-timeout") return;
      callback(fault === "gateway-callback" ? failure() : undefined);
    },
  });
  const state = { successful: ctx.successful, stopping: false };
  const actual = createOwnedFinalizer({ ...ctx, state }, {
    closeSync: ctx.closeSync, mkdirSync: ctx.mkdirSync, rmSync: ctx.rmSync, writeFileSync: ctx.writeFileSync,
    delay: ctx.delay, setTimeout: ctx.setTimeout, clearTimeout: ctx.clearTimeout, console: ctx.console,
    kill: ctx.process.kill,
    // Zombies only: the group is still signalable and nothing in it runs. An unreadable table proves nothing.
    liveGroupMembers: () => fault === "process-zombies" ? 0 : fault === "process-table-unreadable" ? null : 1,
    exit: ctx.process.exit, setExitCode: code => { ctx.process.exitCode = code; },
    retireReceipt: file => ctx.retainOwnedReceipt(false, false, file), removeDocker: ctx.removeOwnedDockerResources,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) signals.set(signal, () => actual.interrupt(signal));
  let completion;
  if (signalMode === "pending") {
    completion = actual.finalize();
    assert.equal(existsSync(receiptOutput), false, "Normal finalization must retire the receipt before awaiting cleanup.");
    signals.get("SIGTERM")();
    signals.get("SIGINT")();
    assert.equal(existsSync(receiptOutput), false, "Signal invalidation must happen before cleanup settles.");
    release();
  } else if (signalMode === "initial") {
    signals.get("SIGINT")();
    assert.equal(existsSync(receiptOutput), false, "A signal must synchronously retire the child receipt.");
    completion = actual.cleanup();
  } else completion = actual.finalize();
  await assert.doesNotReject(completion, `${fault}: cleanup errors must invalidate acceptance and still reach remaining cleanup.`);
  await new Promise(resolve => setImmediate(resolve));
  if (signalMode === "after-success") {
    assert.equal(readFileSync(receiptOutput, "utf8"), commit + "\n");
    signals.get("SIGTERM")();
    assert.equal(existsSync(receiptOutput), false);
    await new Promise(resolve => setImmediate(resolve));
  }
  const clean = fault === "none" || fault === "process-zombies";
  const accepted = clean && !signalMode;
  assert.equal(existsSync(receiptOutput), accepted, `${fault}: failed finalization must remove acceptance.`);
  assert.equal(status.passed, accepted, `${fault}: in-memory status must be truthful.`);
  if (fault !== "status-directory" && fault !== "status-write") {
    const stored = JSON.parse(readFileSync(statusFile, "utf8"));
    assert.equal(stored.passed, accepted, `${fault}: persisted status must be truthful.`);
  }
  if (!accepted) assert.ok(ctx.process.exitCode === 1 || calls.includes("exit:1"), `${fault}: failure must reach process status.`);
  if (!clean && fault !== "suite-failed") assert.ok(status.errors?.length, `${fault}: component error must be retained without private error text.`);
  for (const call of ["gateway:0:connections", "gateway:0:close", "gateway:1:connections", "gateway:1:close", "docker", "log", "private-files"]) {
    assert.equal(calls.filter(value => value === call).length, 1, `${fault}: ${call} must run exactly once despite other failures or signals.`);
  }
  assert.ok(calls.includes("process:-456:0"), "Every owned process must reach the final liveness probe.");
  controls++;
}

try {
  const table = {
    "1": "1 (tail) S 0 1 1 0",
    "40": "40 (next-server (v1) S 1 123 123 0",
    "41": "41 (node) Z 1 123 123 0",
    "42": "42 (node) Z 1 456 456 0",
    "self": "",
  };
  const procfs = {
    readdirSync: () => Object.keys(table),
    readFileSync: file => {
      const entry = file.split("/")[2];
      if (!table[entry]) throw failure();
      return table[entry];
    },
  };
  assert.equal(liveGroupMembers(123, procfs), 1, "A running member counts, whatever its command name holds.");
  assert.equal(liveGroupMembers(456, procfs), 0, "A group of zombies only has no running member.");
  assert.equal(liveGroupMembers(789, procfs), 0);
  assert.equal(liveGroupMembers(123, { readdirSync: () => { throw failure(); } }), null, "No process table, no answer.");
  await scenario("none");
  for (const fault of ["gateway-0-connections", "gateway-1-connections", "gateway-close", "gateway-callback", "gateway-timeout", "log-close", "private-files", "process-term", "process-kill", "process-probe", "process-remains", "process-zombies", "process-table-unreadable", "process-settle", "docker-throw", "docker-reject", "status-directory", "status-write", "status-write-once", "receipt-write", "receipt-remove-once", "suite-failed"]) await scenario(fault);
  for (const signal of ["pending", "initial", "after-success"]) await scenario("none", signal);
  const entrypoint = path.join(fixtures, "entrypoint");
  mkdirSync(path.join(entrypoint, "ci/gitlab"), { recursive: true });
  mkdirSync(path.join(entrypoint, "ci-receipts"));
  for (const name of ["owned-isolation.mjs", "owned-isolation-config.mjs", "owned-isolation-provenance.mjs", "owned-isolation-gateway.mjs", "owned-isolation-lifecycle.mjs", "runtime-evidence.mjs", "isolation-checks.mjs", "owned-resource-bounds.mjs", "assert-git-metadata.sh"]) {
    copyFileSync(new URL(name, import.meta.url), path.join(entrypoint, "ci/gitlab", name));
  }
  const stale = path.join(entrypoint, "ci-receipts/database.sha");
  writeFileSync(stale, "b".repeat(40) + "\n");
  const stopped = spawnSync(process.execPath, [path.join(entrypoint, "ci/gitlab/owned-isolation.mjs")], {
    cwd: entrypoint, env: { PATH: process.env.PATH }, encoding: "utf8", timeout: 10_000,
  });
  assert.equal(stopped.status, 1, "The actual launcher must fail closed before services and run its finalizer.");
  assert.match(stopped.stderr, /failed during preflight/);
  assert.equal(existsSync(stale), false, "The actual launcher must remove a stale child receipt.");
  const stoppedStatus = JSON.parse(readFileSync(path.join(entrypoint, "ci-receipts/owned-isolation.json"), "utf8"));
  assert.equal(stoppedStatus.passed, false);
  assert.equal(stoppedStatus.cleanup, true);
  controls++;
  console.log(`OK: actual production cleanup/finalizer passed ${controls} zero-service cases; each component failure invalidates acceptance, all remaining components run, and signals retire receipts immediately without duplicate cleanup.`);
} finally {
  rmSync(fixtures, { recursive: true, force: true });
}
