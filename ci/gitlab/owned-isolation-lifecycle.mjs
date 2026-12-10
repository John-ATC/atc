import { closeSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { safeErrorCode } from "./runtime-evidence.mjs";

/** Only exact names with this invocation's label are eligible for removal. */
export function removeOwnedDockerResources(resources, run, docker) {
  let okay = true;
  for (const container of [...resources.containers].reverse()) {
    try {
      const label = docker(["inspect", "--format", '{{index .Config.Labels "atc.owned-isolation"}}', container]).trim();
      if (label !== run) { okay = false; continue; }
      docker(["rm", "--force", "--volumes", container]);
    } catch {
      try { if (docker(["ps", "--all", "--quiet", "--filter", `name=^/${container}$`]).trim()) okay = false; }
      catch { okay = false; }
    }
  }
  for (const [kind, created] of [["network", resources.network], ["volume", resources.volume]]) {
    if (!created) continue;
    try {
      const label = docker([kind, "inspect", "--format", '{{index .Labels "atc.owned-isolation"}}', run]).trim();
      if (label !== run) { okay = false; continue; }
      docker([kind, "rm", run]);
    } catch { okay = false; }
  }
  if (resources.containers.length) {
    try { if (docker(["ps", "--all", "--quiet", "--filter", `label=atc.owned-isolation=${run}`]).trim()) okay = false; }
    catch { okay = false; }
  }
  return okay;
}

export function retainOwnedReceipt(successful, cleaned, filename) {
  const accepted = successful === true && cleaned === true;
  if (!accepted) rmSync(filename, { force: true });
  return accepted;
}

/**
 * How many members of a process group are still running. A killed process whose parent never
 * collects it stays in the process table as a zombie (state Z) and keeps the group signalable; it
 * runs nothing and holds nothing, so it does not count. Returns null when /proc cannot be read.
 */
export function liveGroupMembers(group, fs = { readdirSync, readFileSync }) {
  let entries;
  try { entries = fs.readdirSync("/proc"); } catch { return null; }
  let live = 0;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let stat;
    try { stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8"); } catch { continue; }
    // The command name sits in parentheses and may itself hold spaces or parentheses.
    const [state, , processGroup] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(processGroup) === group && state !== "Z") live += 1;
  }
  return live;
}

export function createOwnedFinalizer(context, effects = {}) {
  const { root, resources, receiptOutput, status, state, docker } = context;
  const io = {
    closeSync, mkdirSync, rmSync, writeFileSync, delay, setTimeout, clearTimeout, console,
    kill: (pid, signal) => process.kill(pid, signal),
    liveGroupMembers,
    exit: code => process.exit(code),
    setExitCode: code => { process.exitCode = code; },
    retireReceipt: filename => retainOwnedReceipt(false, false, filename),
    removeDocker: removeOwnedDockerResources,
    ...effects,
  };
  function cleanupFailure(component, error) {
    const code = safeErrorCode(error);
    (status.errors ??= []).push({ component, code });
    status.failedStage ??= component;
    status.passed = false;
    return false;
  }
  function invalidateReceipt() {
    try { io.retireReceipt(receiptOutput); return true; }
    catch (error) { return cleanupFailure("receipt-removal", error); }
  }
  function writeStatus() {
    if (context.evidence) {
      context.evidence.data.cleanup = status.cleanup;
      context.evidence.data.passed = status.passed;
      context.evidence.write();
    }
    io.mkdirSync(path.join(root, "ci-receipts"), { recursive: true });
    io.writeFileSync(path.join(root, "ci-receipts/owned-isolation.json"), JSON.stringify(status, null, 2) + "\n");
  }
  let cleanupPromise;
  async function cleanup() {
    if (cleanupPromise) return cleanupPromise;
    // A runner kill during awaited cleanup must not upload the child's acceptance token.
    const retired = invalidateReceipt();
    cleanupPromise = (async () => {
      let okay = retired;
      const attempt = async (component, operation) => {
        try { await operation(); }
        catch (error) { okay = cleanupFailure(component, error); }
      };
      // Persist before killing processes or deleting the only private runtime output.
      await attempt("diagnostic-capture", () => context.captureDiagnostics?.());
      await attempt("diagnostic-publication", () => context.evidence?.write());
      for (const signal of ["SIGTERM", "SIGKILL", 0]) {
        for (const child of resources.children) {
          if (!child.pid) continue;
          await attempt(`process-${signal}`, () => {
            try {
              io.kill(-child.pid, signal);
              // Anything but a count of zero fails, including a process table that cannot be read.
              if (signal === 0 && io.liveGroupMembers(child.pid) !== 0) throw Object.assign(new Error("Owned process group remains."), { code: "STILL_RUNNING" });
            } catch (error) { if (error.code !== "ESRCH") throw error; }
          });
        }
        if (signal !== 0) await attempt("process-settle", () => io.delay(signal === "SIGTERM" ? 1000 : 200));
      }
      for (const [index, server] of resources.servers.entries()) {
        await attempt(`gateway-${index}-connections`, () => server.closeAllConnections());
        await attempt(`gateway-${index}-close`, () => new Promise((resolve, reject) => {
          const timer = io.setTimeout(() => reject(Object.assign(new Error("Gateway close timed out."), { code: "ETIMEDOUT" })), 5000);
          try {
            server.close(error => { io.clearTimeout(timer); error ? reject(error) : resolve(); });
          } catch (error) { io.clearTimeout(timer); reject(error); }
        }));
      }
      await attempt("docker", () => {
        if (!io.removeDocker(resources, context.run, docker)) throw Object.assign(new Error("Owned Docker cleanup failed."), { code: "CLEANUP_REJECTED" });
      });
      if (context.log !== undefined) await attempt("log-close", () => io.closeSync(context.log));
      if (context.temporary) await attempt("private-files", () => io.rmSync(context.temporary, { recursive: true, force: true }));
      return okay;
    })();
    return cleanupPromise;
  }
  let finalizationPromise;
  async function finalize() {
    if (finalizationPromise) return finalizationPromise;
    finalizationPromise = (async () => {
      try { status.cleanup = await cleanup(); }
      catch (error) { status.cleanup = cleanupFailure("cleanup", error); }
      status.passed = state.successful === true && status.cleanup === true && !state.stopping;
      if (status.passed) {
        try {
          writeStatus();
          io.writeFileSync(receiptOutput, status.commit + "\n", { mode: 0o600, flag: "wx" });
        } catch (error) { cleanupFailure("acceptance-publication", error); }
      }
      if (!status.passed) {
        invalidateReceipt();
        try { writeStatus(); }
        catch (error) {
          cleanupFailure("status-publication", error);
          io.console.error("ERROR: owned isolation could not persist its failure status.");
        }
        io.setExitCode(1);
      } else io.console.log("Owned main/RAG isolation passed and all disposable resources were removed.");
      return status.passed;
    })();
    return finalizationPromise;
  }
  function interrupt(signal) {
    if (state.stopping) return;
    state.stopping = true;
    state.successful = false;
    status.passed = false;
    status.failedStage = signal;
    if (context.evidence) context.evidence.data.failure = context.evidence.end({ signal });
    invalidateReceipt();
    void finalize().finally(() => {
      invalidateReceipt();
      try { writeStatus(); }
      catch (error) {
        cleanupFailure("status-publication", error);
        io.console.error("ERROR: interrupted owned isolation could not persist its failure status.");
      }
      io.exit(1);
    });
  }
  return { cleanup, finalize, interrupt };
}
