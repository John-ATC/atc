import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const moduleUrl = pathToFileURL(realpathSync(fileURLToPath(import.meta.url)));

const stages = new Set(["preflight", "official-images", "managed-postgres", "real-auth-schema", "real-app-bootstrap", "mandatory-database-isolation", "cleanup", "credential", "docker-api", "postgres-create", "postgres-readiness", "resource-baseline", "resource-final", "postgrest", "jwt-generation", "chromium", "create-main", "create-rag", "vector", "bootstrap-main", "bootstrap-rag", "migrate-main", "migrate-rag", "grants", "seed", "rls-coverage", "tenant-columns", "revision", "playwright"]);
const operations = new Set(["preflight", "docker-api", "docker-info", "image-pull", "network-create", "volume-create", "postgres-create", "postgres-readiness", "postgres-role-passwords", "database-clone", "auth-create", "auth-readiness", "auth-stop", "auth-start", "storage-create", "storage-readiness", "storage-stop", "storage-start", "rest-main-create", "rest-main-readiness", "rest-rag-create", "rest-rag-readiness", "redis-create", "gateway-main", "gateway-rag", "main-app-spawn", "rag-app-spawn", "main-app-readiness", "rag-app-readiness", "database-checks", "source-verification", "receipt-verification", "cleanup", ...stages]);
const signals = new Set(["SIGINT", "SIGTERM", "SIGKILL", "SIGABRT", "SIGSEGV", "SIGBUS", "SIGPIPE"]);
const codes = new Set(["EACCES", "EIO", "ENOENT", "EPERM", "ETIMEDOUT", "ESRCH", "ENOBUFS", "EPIPE", "CLEANUP_REJECTED", "STILL_RUNNING", "RESOURCE_BOUNDS", "UNEXPECTED_EXIT", "EVIDENCE_UNAVAILABLE", "FAILED"]);
const services = ["db", "auth", "storage", "rest-main", "rest-rag", "redis"];
const integer = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12 ? value : null;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15 ? value : null;
export const safeErrorCode = error => codes.has(error?.code) ? error.code : "FAILED";
export function safeFailure(error) {
  return { exitCode: integer(error?.status ?? error?.exitCode), signal: signals.has(error?.signal) ? error.signal : null, code: safeErrorCode(error) };
}
export function atomicEvidence(filename, value) {
  mkdirSync(path.dirname(filename), { recursive: true });
  if (lstatSync(path.dirname(filename)).isSymbolicLink()) throw new Error("Unsafe evidence directory.");
  const pending = `${filename}.${randomBytes(8).toString("hex")}.pending`;
  try {
    writeFileSync(pending, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(pending, filename);
  } finally { rmSync(pending, { force: true }); }
}
export function readEvidence(filename) {
  const stat = lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) throw new Error("Unsafe evidence input.");
  return JSON.parse(readFileSync(filename, "utf8"));
}
export function observeOwnedContainers(resources, run, docker, label = "atc.owned-isolation") {
  return resources.containers.slice(0, services.length).map(name => {
    const service = label === "atc.e2e" ? "db" : services.find(value => name === `${run}-${value}`);
    const unavailable = { service: service ?? "unknown", observation: "unavailable", state: null };
    if (!service || (label === "atc.e2e" && name !== run)) return unavailable;
    try {
      const raw = JSON.parse(docker(["inspect", "--format", `{"owner":{{json (index .Config.Labels "${label}")}},"state":{{json .State}},"image":{{json .Image}}}`, name], { timeout: 5000, maxBuffer: 65536 }));
      if (raw.owner !== run) return { ...unavailable, observation: "ownership-mismatch" };
      const state = raw.state;
      return { service, observation: "observed", state: {
        status: ["created", "running", "paused", "restarting", "removing", "exited", "dead"].includes(state?.Status) ? state.Status : "unknown",
        running: typeof state?.Running === "boolean" ? state.Running : null,
        exitCode: integer(state?.ExitCode), oomKilled: typeof state?.OOMKilled === "boolean" ? state.OOMKilled : null,
        health: ["starting", "healthy", "unhealthy"].includes(state?.Health?.Status) ? state.Health.Status : "unavailable",
        imageId: /^sha256:[0-9a-f]{64}$/.test(raw.image ?? "") ? raw.image : null,
      } };
    } catch { return unavailable; }
  });
}
export function createRuntimeEvidence(root, kind, source = process.env) {
  if (!["owned-isolation", "e2e-local"].includes(kind)) throw new Error("Unsupported runtime evidence kind.");
  const filename = path.join(root, `ci-receipts/${kind}-diagnostic.json`);
  const data = { schema: 1, kind, commit: /^[0-9a-f]{40}$/.test(source.CI_COMMIT_SHA ?? "") ? source.CI_COMMIT_SHA : null,
    jobId: /^\d{1,20}$/.test(source.CI_JOB_ID ?? "") ? source.CI_JOB_ID : null,
    passed: false, cleanup: null, active: null, failure: null, events: [], droppedEvents: 0, ownedContainerState: [], ownedProcessState: [], startedAtMs: Date.now() };
  function project(data) {
    const event = row => row ? {
      stage: stages.has(row.stage) ? row.stage : "preflight", substage: operations.has(row.substage) ? row.substage : "preflight",
      elapsedMs: integer(row.elapsedMs), outcome: ["passed", "failed"].includes(row.outcome) ? row.outcome : "unknown",
      exitCode: integer(row.exitCode), signal: signals.has(row.signal) ? row.signal : null, code: codes.has(row.code) ? row.code : null,
    } : null;
    const container = row => ({ service: services.includes(row.service) ? row.service : "unknown",
      observation: ["observed", "unavailable", "ownership-mismatch"].includes(row.observation) ? row.observation : "unavailable",
      state: row.state ? {
        status: ["created", "running", "paused", "restarting", "removing", "exited", "dead"].includes(row.state.status) ? row.state.status : "unknown",
        running: typeof row.state.running === "boolean" ? row.state.running : null, exitCode: integer(row.state.exitCode),
        oomKilled: typeof row.state.oomKilled === "boolean" ? row.state.oomKilled : null,
        health: ["starting", "healthy", "unhealthy"].includes(row.state.health) ? row.state.health : "unavailable",
        imageId: /^sha256:[0-9a-f]{64}$/.test(row.state.imageId ?? "") ? row.state.imageId : null,
      } : null });
    return { schema: 1, kind,
      commit: /^[0-9a-f]{40}$/.test(data.commit ?? "") ? data.commit : null,
      jobId: /^\d{1,20}$/.test(data.jobId ?? "") ? data.jobId : null,
      passed: data.passed === true, cleanup: typeof data.cleanup === "boolean" ? data.cleanup : null,
      active: data.active ? { stage: stages.has(data.active.stage) ? data.active.stage : "preflight", substage: operations.has(data.active.substage) ? data.active.substage : "preflight" } : null,
      failure: event(data.failure), events: data.events.slice(-128).map(event), droppedEvents: integer(data.droppedEvents),
      startedAtMs: timestamp(data.startedAtMs), ownedContainerState: data.ownedContainerState.slice(0, services.length).map(container),
      ownedProcessState: data.ownedProcessState.slice(0, 3).map(row => ({ family: ["main", "rag", "database-checks"].includes(row.family) ? row.family : "unknown", exitCode: integer(row.exitCode), signal: signals.has(row.signal) ? row.signal : null })),
    };
  }
  return {
    data,
    begin(stage, operation = stage) {
      data.active = { stage: stages.has(stage) ? stage : "preflight", substage: operations.has(operation) ? operation : "preflight" };
      data.startedAtMs = Date.now();
    },
    end(error) {
      const event = { ...data.active, elapsedMs: Math.max(0, Date.now() - data.startedAtMs), outcome: error ? "failed" : "passed",
        ...(error ? safeFailure(error) : { exitCode: 0, signal: null, code: null }) };
      data.events.push(event);
      if (data.events.length > 128) { data.events.shift(); data.droppedEvents++; }
      return event;
    },
    restore(previous) {
      if (!previous || !Array.isArray(previous.events) || !Array.isArray(previous.ownedContainerState) || !Array.isArray(previous.ownedProcessState)
        || previous.events.some(row => !row || typeof row !== "object" || Array.isArray(row))
        || previous.commit !== data.commit || previous.jobId !== data.jobId
        || timestamp(previous.startedAtMs) === null || integer(previous.droppedEvents) === null
        || !isDeepStrictEqual(project(previous), previous)) throw new Error("Invalid saved runtime evidence.");
      Object.assign(data, previous);
    },
    write() { atomicEvidence(filename, project(data)); },
  };
}

// The shell supplies only enum stage names and numeric outcomes; no shell command or log is serialized.
if (process.argv[1] && existsSync(process.argv[1]) && moduleUrl.href === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../..");
  const filename = path.join(root, "ci-receipts/e2e-local-diagnostic.json");
  try {
    const evidence = createRuntimeEvidence(root, "e2e-local");
    const [action, value, signal, container] = process.argv.slice(2);
    if (action !== "init") evidence.restore(readEvidence(filename));
    if (action === "init") evidence.begin("credential");
    else if (action === "begin" && stages.has(value)) {
      evidence.end(); evidence.begin(value);
    } else if (action === "finish" && /^\d{1,3}$/.test(value ?? "") && (!signal || signals.has(signal))) {
      const outcome = evidence.end(Number(value) === 0 && !signal ? undefined : { status: Number(value), signal });
      if (Number(value) !== 0 || signal) evidence.data.failure = outcome;
      if (container && /^atc-e2e-\d{1,20}-[0-9a-f]{12,64}$/.test(container)) {
        evidence.data.ownedContainerState = observeOwnedContainers({ containers: [container] }, container,
          (args, options) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }), "atc.e2e");
      }
      evidence.data.passed = false;
    } else if (action === "cleaned" && ["0", "1"].includes(value)) {
      evidence.data.cleanup = value === "0";
      evidence.data.passed = value === "0" && evidence.data.failure === null && evidence.data.active?.stage === "playwright";
    } else if (action === "resource-failure") {
      const prior = evidence.data.failure;
      evidence.begin("resource-final");
      evidence.data.failure = prior ?? evidence.end({ code: "RESOURCE_BOUNDS" });
      evidence.data.passed = false;
    } else throw new Error("Unsupported diagnostic operation.");
    evidence.write();
  } catch {
    try {
      const rejected = createRuntimeEvidence(root, "e2e-local");
      rejected.begin("preflight");
      rejected.data.failure = rejected.end({ code: "EVIDENCE_UNAVAILABLE" });
      rejected.data.cleanup = false;
      rejected.write();
    } catch { try { rmSync(filename, { force: true }); } catch { /* Keep the caller's cleanup reachable after publication failure. */ } }
    console.error("ERROR: runtime diagnostic evidence could not be persisted.");
    process.exitCode = 1;
  }
}
