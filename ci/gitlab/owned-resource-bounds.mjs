import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { images } from "./owned-isolation-config.mjs";
import { checkedSource } from "./owned-isolation-provenance.mjs";

const moduleUrl = pathToFileURL(realpathSync(fileURLToPath(import.meta.url)));

const rootlessImage = "docker:28.5.1-dind-rootless@sha256:87d03cfe51f2bf87eec6dda1922dc572da4d37a1d21c5ca8e8b22c8a1fa107cc";
const endpoint = "tcp://docker:2375";
const maxBytes = 131072;
const integer = /^(0|[1-9][0-9]{0,15})$/;
const hash = /^[0-9a-f]{40}$/;
const containerId = /^[0-9a-f]{64}$/;
const memoryKeys = ["low", "high", "max", "oom", "oom_kill", "oom_group_kill"];
const cpuKeys = ["usage_usec", "user_usec", "system_usec", "nr_periods", "nr_throttled", "throttled_usec"];
export const resourcePolicy = Object.freeze({
  mode: "measured-shared-parent", childEnforcement: false,
  job: Object.freeze({ memoryBytes: 3221225472, cpuRatio: 3 }),
  service: Object.freeze({ memoryBytes: 1610612736, cpuRatio: 1, pids: 512 }),
  swap: "observe-existing-parent-policy", rootlessImage,
});

class ResourceObservationError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code) { throw new ResourceObservationError(code); }
function requireValue(condition, code) { if (!condition) fail(code); }
function numeric(value, positive = false) {
  requireValue(typeof value === "string" && integer.test(value), "INVALID_NUMERIC_MEASUREMENT");
  const number = Number(value);
  requireValue(Number.isSafeInteger(number) && number >= (positive ? 1 : 0), "INVALID_NUMERIC_MEASUREMENT");
  return number;
}
function limited(value, pattern, code) {
  requireValue(typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) && pattern.test(value), code);
  return value;
}
function safeError(error) {
  return error instanceof ResourceObservationError ? error.code
    : ["ENOENT", "EACCES", "EPERM", "ETIMEDOUT", "ENOTDIR"].includes(error?.code) ? error.code : "OBSERVATION_UNAVAILABLE";
}
function timestamp(value, nanoseconds = false) {
  limited(value, nanoseconds ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.[0-9]{1,9})?Z$/
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.[0-9]{3}Z$/, "INVALID_OBSERVATION_TIME");
  const canonical = value.replace(/(?:\.([0-9]+))?Z$/, (_, fraction = "") => "." + fraction.padEnd(3, "0").slice(0, 3) + "Z");
  requireValue(Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === canonical, "INVALID_OBSERVATION_TIME");
  return value;
}
function optionalNumeric(value) { return value === "unavailable" ? { status: "unavailable" } : { status: "observed", value: numeric(value) }; }

// Fixed metadata only. The ordinary PostgreSQL image supplies this shell; no shell
// is assumed in PostgREST or any other sibling, and no extra container is created.
export const cgroupProbeScript = `set -eu
printf 'challenge=%s\\n' "$1"
printf 'hostname='; cat /proc/sys/kernel/hostname
if [ -r /proc/sys/kernel/random/boot_id ]; then printf 'bootId='; cat /proc/sys/kernel/random/boot_id; else printf 'bootId=unavailable\\n'; fi
printf 'namespace='; readlink /proc/self/ns/cgroup
printf 'device='; stat -c '%d' /sys/fs/cgroup
printf 'inode='; stat -c '%i' /sys/fs/cgroup
printf 'selfMembership='; cat /proc/self/cgroup
printf 'initMembership='; cat /proc/1/cgroup
while IFS= read -r line; do
  case "$line" in *' - cgroup2 '*) printf 'mount=%s\\n' "$line";; esac
done < /proc/self/mountinfo
for name in memory.max memory.swap.max memory.current memory.peak memory.events pids.max pids.current pids.peak pids.events cpu.max cpu.stat; do
  if [ -r "/sys/fs/cgroup/$name" ]; then
    while IFS= read -r value || [ -n "$value" ]; do printf '%s=%s\\n' "$name" "$value"; done < "/sys/fs/cgroup/$name"
  else printf '%s=unavailable\\n' "$name"; fi
done
while read -r name value unit rest; do
  case "$name" in SwapTotal:|SwapFree:) printf '%s=%s\\n' "$name" "$value";; esac
done < /proc/meminfo
`;

/** Parse the mounted namespace root only; other layouts fail closed, not guessed. */
export function parseCgroupObservation(text, challenge) {
  requireValue(typeof text === "string" && Buffer.byteLength(text) <= maxBytes, "INVALID_OBSERVATION_SIZE");
  const fields = new Map();
  const allowed = new Set(["challenge", "hostname", "bootId", "namespace", "device", "inode", "selfMembership", "initMembership", "mount",
    "memory.max", "memory.swap.max", "memory.current", "memory.peak", "memory.events", "pids.max", "pids.current", "pids.peak", "pids.events", "cpu.max", "cpu.stat", "SwapTotal:", "SwapFree:"]);
  for (const line of text.trimEnd().split("\n")) {
    const at = line.indexOf("=");
    requireValue(at > 0 && line.length <= 8192, "INVALID_OBSERVATION_FIELD");
    const key = line.slice(0, at);
    requireValue(allowed.has(key), "INVALID_OBSERVATION_FIELD");
    const values = fields.get(key) ?? [];
    values.push(line.slice(at + 1));
    fields.set(key, values);
  }
  const one = key => {
    requireValue(fields.get(key)?.length === 1, "MISSING_OR_DUPLICATE_MEASUREMENT");
    return fields.get(key)[0];
  };
  requireValue(one("challenge") === challenge && /^[0-9a-f]{64}$/.test(challenge), "CHALLENGE_MISMATCH");
  const self = one("selfMembership");
  const init = one("initMembership");
  requireValue(self === "0::/" && init === self, "UNSUPPORTED_CGROUP_MEMBERSHIP");
  const mount = one("mount").split(" ");
  const separator = mount.indexOf("-");
  requireValue(separator >= 6 && mount[separator + 1] === "cgroup2" && mount[3] === "/" && mount[4] === "/sys/fs/cgroup"
    && /^[0-9]{1,20}:[0-9]{1,20}$/.test(mount[2]), "UNSUPPORTED_CGROUP_MOUNT");
  const cpu = one("cpu.max").split(/\s+/);
  requireValue(cpu.length === 2, "INVALID_CPU_LIMIT");
  const quota = numeric(cpu[0], true);
  const period = numeric(cpu[1], true);
  const counters = (field, required, allowedKeys) => {
    const result = {}, seen = new Set();
    requireValue(fields.has(field), "COUNTERS_UNAVAILABLE");
    for (const entry of fields.get(field)) {
      const pair = entry.split(/\s+/);
      // Kernel extensions include namespaced counters; only reviewed keys enter receipts.
      requireValue(pair.length === 2 && pair[0].length <= 64 && /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/.test(pair[0]) && !seen.has(pair[0]), "INVALID_COUNTER");
      seen.add(pair[0]);
      const value = numeric(pair[1]);
      if (allowedKeys.includes(pair[0])) result[pair[0]] = value;
    }
    for (const key of required) requireValue(Object.hasOwn(result, key), "COUNTERS_UNAVAILABLE");
    return result;
  };
  const swap = one("memory.swap.max");
  const pids = one("pids.max");
  const hostSwapTotalBytes = numeric(one("SwapTotal:")) * 1024;
  const hostSwapFreeBytes = numeric(one("SwapFree:")) * 1024;
  requireValue(Number.isSafeInteger(hostSwapTotalBytes) && Number.isSafeInteger(hostSwapFreeBytes), "INVALID_NUMERIC_MEASUREMENT");
  return {
    observationStatus: "observed", challenge,
    identity: {
      bootId: one("bootId") === "unavailable" ? null : limited(one("bootId"), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "INVALID_BOOT_ID"),
      bootIdStatus: one("bootId") === "unavailable" ? "unavailable" : "observed",
      hostname: limited(one("hostname"), /^[a-zA-Z0-9_.-]{1,64}$/, "INVALID_HOSTNAME"),
      namespace: limited(one("namespace"), /^cgroup:\[[0-9]{1,20}\]$/, "INVALID_NAMESPACE"),
      device: numeric(one("device")), inode: numeric(one("inode"), true),
      membership: self, initMembership: init, mountRoot: "/", mountPoint: "/sys/fs/cgroup", mountDevice: mount[2],
      method: "live-proc-membership-and-cgroup-v2-mounted-root",
    },
    limits: {
      memoryBytes: numeric(one("memory.max"), true), cpu: { quota, period, ratio: quota / period },
      pids: pids === "max" ? { status: "unbounded" } : { status: "observed", value: numeric(pids, true) },
      swap: swap === "max" ? { status: "unbounded" } : { status: "observed", value: numeric(swap) },
    },
    usage: {
      memoryCurrentBytes: numeric(one("memory.current")), memoryPeakBytes: optionalNumeric(one("memory.peak")),
      pidsCurrent: numeric(one("pids.current")), pidsPeak: optionalNumeric(one("pids.peak")),
      hostSwapTotalBytes, hostSwapFreeBytes,
    },
    memoryEvents: counters("memory.events", ["oom", "oom_kill"], memoryKeys),
    pidsEvents: counters("pids.events", ["max"], ["max"]),
    cpuStat: counters("cpu.stat", cpuKeys, cpuKeys),
  };
}

function binding(context) {
  requireValue(typeof context.run === "string" && (context.run.startsWith(`atc-isolation-${context.jobId}-`) || context.run.startsWith(`atc-e2e-${context.jobId}-`)), "RUN_JOB_BINDING_MISMATCH");
  return {
    commit: limited(context.commit, hash, "INVALID_SOURCE_BINDING"), tree: limited(context.tree, hash, "INVALID_SOURCE_BINDING"),
    jobId: limited(context.jobId, /^[1-9][0-9]{0,19}$/, "INVALID_JOB_BINDING"),
    run: limited(context.run, /^atc-(?:isolation|e2e)-[0-9]+-[0-9a-f]{12,64}$/, "INVALID_RUN_BINDING"),
  };
}
function daemonObservation(info) {
  requireValue(info && typeof info === "object", "DAEMON_UNAVAILABLE");
  requireValue(info.CgroupDriver === "none" && String(info.CgroupVersion) === "2"
    && Array.isArray(info.SecurityOptions) && info.SecurityOptions.some(value => /^name=rootless(?:,|$)/.test(value)), "UNSUPPORTED_DAEMON");
  return {
    id: limited(info.ID, /^[a-zA-Z0-9:-]{8,80}$/, "INVALID_DAEMON_ID"),
    name: limited(info.Name, /^[a-zA-Z0-9_.-]{1,64}$/, "INVALID_DAEMON_NAME"),
    architecture: limited(info.Architecture, /^(?:arm64|aarch64)$/, "UNEXPECTED_DAEMON_ARCHITECTURE"),
    cgroupDriver: "none", cgroupVersion: 2, rootless: true,
    securityOptions: ["rootless", ...(info.SecurityOptions.some(value => /^name=seccomp(?:,|$)/.test(value)) ? ["seccomp"] : [])],
    controllerSupport: Object.fromEntries(["MemoryLimit", "SwapLimit", "CpuCfsPeriod", "CpuCfsQuota", "PidsLimit"].map(key => {
      requireValue(typeof info[key] === "boolean", "CONTROLLER_SUPPORT_UNAVAILABLE");
      return [key, info[key]];
    })),
    childEnforcement: false,
    nameIsHostInspectedOuterId: false,
  };
}
function containerObservation(raw, name, run, expectedImage) {
  requireValue(typeof expectedImage === "string" && raw?.Config?.Image === expectedImage, "CONTAINER_IMAGE_MISMATCH");
  requireValue(raw && raw.Name === `/${name}` && raw.Config?.Labels?.["atc.owned-isolation"] === run, "CONTAINER_OWNERSHIP_MISMATCH");
  const host = raw.HostConfig;
  requireValue(host && host.Privileged === false && ["", "private"].includes(host.CgroupnsMode)
    && host.CgroupParent === "" && host.PidMode === "" && ["", "private"].includes(host.IpcMode)
    && (host.UsernsMode === "" || host.UsernsMode === undefined)
    && (host.SecurityOpt == null || (Array.isArray(host.SecurityOpt) && host.SecurityOpt.every(value => ["no-new-privileges", "no-new-privileges:true"].includes(value))))
    && ["CapAdd", "Devices", "DeviceRequests", "Binds", "VolumesFrom"].every(key => host[key] == null || (Array.isArray(host[key]) && host[key].length === 0))
    && (host.Mounts == null || (Array.isArray(host.Mounts) && host.Mounts.every(value => value.Type === "volume" && value.Source === run)))
    && (raw.Mounts == null || (Array.isArray(raw.Mounts) && raw.Mounts.every(value => value.Type === "volume"))), "NONINHERITED_CONTAINER_LINEAGE");
  requireValue(raw.State && typeof raw.State.OOMKilled === "boolean" && typeof raw.State.Running === "boolean"
    && typeof raw.State.Dead === "boolean" && typeof raw.State.Restarting === "boolean"
    && Number.isSafeInteger(raw.State.Pid) && raw.State.Pid > 0 && Number.isSafeInteger(raw.State.ExitCode)
    && raw.State.ExitCode >= 0 && raw.State.ExitCode <= 255 && Number.isSafeInteger(raw.RestartCount) && raw.RestartCount >= 0, "CONTAINER_STATE_UNAVAILABLE");
  const requested = { memoryBytes: host.Memory, memorySwapBytes: host.MemorySwap, nanoCpus: host.NanoCpus, pids: host.PidsLimit ?? null };
  requireValue([requested.memoryBytes, requested.memorySwapBytes, requested.nanoCpus].every(value => Number.isSafeInteger(value) && value >= 0)
    && (requested.pids === null || (Number.isSafeInteger(requested.pids) && requested.pids >= -1)), "INVALID_CHILD_REQUEST");
  if (run.startsWith("atc-isolation-")) {
    const role = name.slice(run.length + 1);
    const mib = { db: 768, auth: 128, "rest-main": 128, "rest-rag": 128, redis: 64 }[role];
    requireValue(mib && requested.memoryBytes === mib * 1048576 && requested.memorySwapBytes === requested.memoryBytes
      && requested.nanoCpus === 1e9 && requested.pids === 128, "CHILD_REQUEST_CHANGED");
  }
  return {
    observationStatus: "observed", name, id: limited(raw.Id, containerId, "INVALID_CONTAINER_ID"),
    image: limited(raw.Config.Image, /^[a-zA-Z0-9._/:@-]{1,1024}@sha256:[0-9a-f]{64}$/, "UNPINNED_CHILD_IMAGE"),
    ownedRun: run, pidInDaemonNamespace: raw.State.Pid, requestedChildLimits: requested, childEnforcement: false,
    membership: "inferred-from-verified-ordinary-launch-in-current-rootless-driver-none-daemon",
    launchLineage: "no-alternate-cgroup-pid-namespace-privilege-capability-or-host-mount",
    state: { running: raw.State.Running, oomKilled: raw.State.OOMKilled, dead: raw.State.Dead, restarting: raw.State.Restarting,
      exitCode: raw.State.ExitCode, restartCount: raw.RestartCount,
      startedAt: timestamp(raw.State.StartedAt, true) },
  };
}
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function sameParent(left, right) {
  return ["bootId", "bootIdStatus", "device", "inode", "membership", "initMembership", "mountRoot", "mountPoint", "mountDevice"].every(key => left?.[key] === right?.[key]);
}

/** This gate accepts collected evidence only; it does not attest test completion. */
export function evaluateOwnedResourceBounds(snapshot, baseline = null) {
  const errors = [];
  const check = (condition, code) => { if (!condition && !errors.includes(code)) errors.push(code); };
  check(snapshot?.observationStatus === "observed", "OBSERVATION_UNAVAILABLE");
  check(snapshot?.daemon?.childEnforcement === false, "CHILD_ENFORCEMENT_MISREPRESENTED");
  for (const [kind, policy] of [["job", resourcePolicy.job], ["service", resourcePolicy.service]]) {
    const sample = snapshot?.[kind];
    check(sample?.observationStatus === "observed", `${kind.toUpperCase()}_OBSERVATION_UNAVAILABLE`);
    check(Number.isSafeInteger(sample?.limits?.memoryBytes) && sample.limits.memoryBytes > 0 && sample.limits.memoryBytes <= policy.memoryBytes, `${kind.toUpperCase()}_MEMORY_LIMIT_REJECTED`);
    check(Number.isSafeInteger(sample?.limits?.cpu?.quota) && sample.limits.cpu.quota > 0
      && Number.isSafeInteger(sample?.limits?.cpu?.period) && sample.limits.cpu.period > 0
      && sample.limits.cpu.quota <= policy.cpuRatio * sample.limits.cpu.period, `${kind.toUpperCase()}_CPU_LIMIT_REJECTED`);
    if (kind === "service") check(sample?.limits?.pids?.status === "observed" && Number.isSafeInteger(sample.limits.pids.value)
      && sample.limits.pids.value > 0 && sample.limits.pids.value <= policy.pids, "SERVICE_PID_LIMIT_REJECTED");
    check(sample?.memoryEvents?.oom === 0 && sample?.memoryEvents?.oom_kill === 0
      && (sample?.memoryEvents?.oom_group_kill ?? 0) === 0, `${kind.toUpperCase()}_OOM_EVENTS_REJECTED`);
    check(sample?.pidsEvents?.max === 0, `${kind.toUpperCase()}_PID_DENIAL_REJECTED`);
    check(["observed", "unbounded"].includes(sample?.limits?.swap?.status)
      && Number.isSafeInteger(sample?.usage?.hostSwapTotalBytes), `${kind.toUpperCase()}_SWAP_UNAVAILABLE`);
    if (baseline) {
      const previous = baseline[kind];
      check(sameParent(sample?.identity, previous?.identity), `${kind.toUpperCase()}_PARENT_CHANGED`);
      check(same(sample?.limits, previous?.limits), `${kind.toUpperCase()}_LIMITS_CHANGED`);
      for (const group of ["memoryEvents", "pidsEvents", "cpuStat"]) {
        for (const [key, value] of Object.entries(previous?.[group] ?? {})) {
          check(Number.isSafeInteger(sample?.[group]?.[key]) && sample[group][key] >= value, `${kind.toUpperCase()}_COUNTERS_CHANGED`);
        }
      }
    }
  }
  if (snapshot?.job?.identity?.bootIdStatus === "observed" && snapshot?.service?.identity?.bootIdStatus === "observed") {
    check(snapshot.job.identity.bootId === snapshot.service.identity.bootId, "PARENT_HOST_MISMATCH");
  }
  check(!sameParent(snapshot?.job?.identity, snapshot?.service?.identity), "JOB_SERVICE_PARENT_NOT_DISTINCT");
  check(Array.isArray(snapshot?.containers) && snapshot.containers.length > 0, "OWNED_CONTAINERS_UNAVAILABLE");
  for (const container of snapshot?.containers ?? []) {
    check(container.observationStatus === "observed" && container.ownedRun === snapshot.binding?.run && container.childEnforcement === false, "CONTAINER_EVIDENCE_REJECTED");
    check(container.state?.running === true && container.state?.oomKilled === false && container.state?.dead === false
      && container.state?.restarting === false && container.state?.restartCount === 0, "CONTAINER_EXIT_OR_OOM_REJECTED");
  }
  if (baseline) {
    check(baseline.observationStatus === "observed" && same(snapshot.binding, baseline.binding), "BASELINE_BINDING_CHANGED");
    check(same(snapshot.daemon, baseline.daemon), "DAEMON_CHANGED");
    check(snapshot.job?.identity?.hostname === baseline.job?.identity?.hostname, "JOB_HOSTNAME_CHANGED");
    check(snapshot.witnessId === baseline.witnessId, "WITNESS_CHANGED");
    for (const previous of baseline.containers ?? []) {
      const current = snapshot.containers?.find(value => value.name === previous.name);
      check(current?.id === previous.id && current?.state?.startedAt === previous.state?.startedAt, "CONTAINER_REPLACED_OR_RESTARTED");
    }
  }
  return { passed: errors.length === 0, status: errors.length ? "rejected" : "observed-contained", errors,
    childEnforcement: false, runtimeAcceptance: false };
}

function assertClosedBaseline(snapshot, context) {
  const keys = (value, allowed) => requireValue(value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key)), "UNRECOGNIZED_BASELINE_FIELD");
  keys(snapshot, ["binding", "phase", "observationStatus", "observedAt", "daemon", "job", "service", "witnessId", "containers", "errors", "result"]);
  keys(snapshot.binding, ["commit", "tree", "jobId", "run"]);
  keys(snapshot.result, ["passed", "status", "errors", "childEnforcement", "runtimeAcceptance"]);
  requireValue(snapshot.phase === "baseline" && snapshot.observationStatus === "observed"
    && snapshot.errors?.length === 0 && snapshot.result.errors?.length === 0, "INVALID_BASELINE_EVIDENCE");
  keys(snapshot.daemon, ["id", "name", "architecture", "cgroupDriver", "cgroupVersion", "rootless", "securityOptions", "controllerSupport", "childEnforcement", "nameIsHostInspectedOuterId"]);
  keys(snapshot.daemon.controllerSupport, ["MemoryLimit", "SwapLimit", "CpuCfsPeriod", "CpuCfsQuota", "PidsLimit"]);
  requireValue(snapshot.daemon.securityOptions.every(value => ["rootless", "seccomp"].includes(value)), "INVALID_BASELINE_EVIDENCE");
  for (const sample of [snapshot.job, snapshot.service]) {
    keys(sample, ["observationStatus", "challenge", "identity", "limits", "usage", "memoryEvents", "pidsEvents", "cpuStat"]);
    keys(sample.identity, ["bootId", "bootIdStatus", "hostname", "namespace", "device", "inode", "membership", "initMembership", "mountRoot", "mountPoint", "mountDevice", "method"]);
    keys(sample.limits, ["memoryBytes", "cpu", "pids", "swap"]);
    keys(sample.limits.cpu, ["quota", "period", "ratio"]);
    keys(sample.limits.pids, ["status", "value"]);
    keys(sample.limits.swap, ["status", "value"]);
    keys(sample.usage, ["memoryCurrentBytes", "memoryPeakBytes", "pidsCurrent", "pidsPeak", "hostSwapTotalBytes", "hostSwapFreeBytes"]);
    keys(sample.usage.memoryPeakBytes, ["status", "value"]);
    keys(sample.usage.pidsPeak, ["status", "value"]);
    for (const [name, allowed] of [["memoryEvents", memoryKeys], ["pidsEvents", ["max"]], ["cpuStat", cpuKeys]]) {
      keys(sample[name], allowed);
      requireValue(Object.values(sample[name]).every(value => Number.isSafeInteger(value) && value >= 0), "INVALID_BASELINE_COUNTER");
    }
  }
  requireValue(Array.isArray(snapshot.containers) && snapshot.containers.length <= 16, "INVALID_BASELINE_EVIDENCE");
  for (const container of snapshot.containers) {
    keys(container, ["observationStatus", "name", "id", "image", "ownedRun", "pidInDaemonNamespace", "requestedChildLimits", "childEnforcement", "membership", "launchLineage", "state"]);
    keys(container.requestedChildLimits, ["memoryBytes", "memorySwapBytes", "nanoCpus", "pids"]);
    keys(container.state, ["running", "oomKilled", "dead", "restarting", "exitCode", "restartCount", "startedAt"]);
  }
  // Re-enter the production parsers instead of trusting a JSON field merely because
  // its key is known. Exact comparison also rejects coercions, missing fields and
  // forged derived/enum values before the saved object can reach an artifact.
  const restoreSample = sample => {
    const identity = sample.identity;
    const scalar = value => value.status === "unbounded" ? "max" : value.value;
    const peak = value => value.status === "unavailable" ? "unavailable" : value.value;
    const lines = [
      ["challenge", sample.challenge], ["hostname", identity.hostname],
      ["bootId", identity.bootIdStatus === "unavailable" ? "unavailable" : identity.bootId],
      ["namespace", identity.namespace], ["device", identity.device], ["inode", identity.inode],
      ["selfMembership", identity.membership], ["initMembership", identity.initMembership],
      ["mount", `1 0 ${identity.mountDevice} ${identity.mountRoot} ${identity.mountPoint} ro - cgroup2 cgroup rw`],
      ["memory.max", sample.limits.memoryBytes], ["memory.swap.max", scalar(sample.limits.swap)],
      ["memory.current", sample.usage.memoryCurrentBytes], ["memory.peak", peak(sample.usage.memoryPeakBytes)],
      ["pids.max", scalar(sample.limits.pids)], ["pids.current", sample.usage.pidsCurrent], ["pids.peak", peak(sample.usage.pidsPeak)],
      ["cpu.max", `${sample.limits.cpu.quota} ${sample.limits.cpu.period}`],
      ["SwapTotal:", sample.usage.hostSwapTotalBytes / 1024], ["SwapFree:", sample.usage.hostSwapFreeBytes / 1024],
    ];
    for (const [field, values] of [["memory.events", sample.memoryEvents], ["pids.events", sample.pidsEvents], ["cpu.stat", sample.cpuStat]]) {
      for (const [key, value] of Object.entries(values)) lines.push([field, `${key} ${value}`]);
    }
    return parseCgroupObservation(lines.map(([key, value]) => `${key}=${value}\n`).join(""), sample.challenge);
  };
  const daemon = snapshot.daemon;
  const restored = {
    binding: binding(snapshot.binding), phase: "baseline", observationStatus: "observed", observedAt: timestamp(snapshot.observedAt),
    daemon: daemonObservation({ ID: daemon.id, Name: daemon.name, Architecture: daemon.architecture,
      CgroupDriver: daemon.cgroupDriver, CgroupVersion: daemon.cgroupVersion,
      SecurityOptions: daemon.securityOptions.map(value => `name=${value}`), ...daemon.controllerSupport }),
    job: restoreSample(snapshot.job), service: restoreSample(snapshot.service),
    witnessId: limited(snapshot.witnessId, containerId, "INVALID_CONTAINER_ID"),
    containers: snapshot.containers.map(container => {
      const run = snapshot.binding.run;
      const name = container.name;
      requireValue(typeof name === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(name)
        && (run.startsWith("atc-isolation-") ? name.startsWith(run + "-") : name === run), "INVALID_OWNED_NAMES");
      const role = name.slice(run.length + 1);
      const expectedImage = run.startsWith("atc-isolation-")
        ? ({ db: images.postgres, auth: images.auth, "rest-main": images.rest, "rest-rag": images.rest, redis: images.redis })[role]
        : context.witnessImage;
      const requested = container.requestedChildLimits;
      const state = container.state;
      const result = containerObservation({ Id: container.id, Name: "/" + name, RestartCount: state.restartCount,
        Config: { Image: container.image, Labels: { "atc.owned-isolation": container.ownedRun } },
        HostConfig: { Privileged: false, CgroupnsMode: "private", CgroupParent: "", PidMode: "", IpcMode: "private",
          Memory: requested.memoryBytes, MemorySwap: requested.memorySwapBytes, NanoCpus: requested.nanoCpus, PidsLimit: requested.pids },
        State: { Running: state.running, OOMKilled: state.oomKilled, Dead: state.dead, Restarting: state.restarting,
          Pid: container.pidInDaemonNamespace, ExitCode: state.exitCode, StartedAt: state.startedAt },
      }, name, run, expectedImage);
      if (result.id === snapshot.witnessId) result.membership = "directly-measured-live-postgres-cgroup-parent";
      return result;
    }), errors: [],
  };
  requireValue(new Set(restored.containers.map(value => value.id)).size === restored.containers.length
    && new Set(restored.containers.map(value => value.name)).size === restored.containers.length
    && restored.containers.filter(value => value.id === restored.witnessId).length === 1, "INVALID_BASELINE_EVIDENCE");
  restored.result = evaluateOwnedResourceBounds(restored);
  requireValue(isDeepStrictEqual(snapshot, restored), "INVALID_BASELINE_VALUE");
}

function readPrivateEvidence(filename) {
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    requireValue(stat.isFile() && (stat.mode & 0o077) === 0 && stat.size > 0 && stat.size <= maxBytes, "INVALID_BASELINE_FILE");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
}

export function createOwnedResourceBounds(context, effects = {}) {
  const expected = binding(context);
  const io = {
    source: () => checkedSource(context.root, expected.commit),
    local: challenge => execFileSync("sh", ["-c", cgroupProbeScript, "--", challenge], { encoding: "utf8", timeout: 5000, maxBuffer: maxBytes, stdio: ["ignore", "pipe", "pipe"] }),
    nonce: () => randomBytes(32).toString("hex"),
    ...effects,
  };
  const output = path.join(context.root, "ci-receipts", context.run.startsWith("atc-e2e-") ? "owned-resource-bounds-e2e.json" : "owned-resource-bounds.json");
  let evidence = { schema: 1, binding: expected, policy: resourcePolicy, baseline: null, final: null,
    passed: false, runtimeAcceptance: false };
  let baselineReadError;
  if (context.resume) {
    try {
      const previous = readPrivateEvidence(output);
      requireValue(previous.schema === 1 && same(previous.binding, expected) && previous.baseline?.result?.passed === true
        && previous.final === null, "BASELINE_BINDING_CHANGED");
      // Retain only the record this exact module emitted; an unrecognized shape cannot be healthy.
      assertClosedBaseline(previous.baseline, context);
      requireValue(evaluateOwnedResourceBounds(previous.baseline).passed, "INVALID_BASELINE_EVIDENCE");
      evidence.baseline = previous.baseline;
    } catch (error) { baselineReadError = safeError(error); }
  }
  function write() {
    const json = JSON.stringify(evidence, null, 2) + "\n";
    requireValue(Buffer.byteLength(json) <= maxBytes, "EVIDENCE_SIZE_EXCEEDED");
    mkdirSync(path.dirname(output), { recursive: true });
    const pending = `${output}.${io.nonce()}.tmp`;
    try { writeFileSync(pending, json, { mode: 0o600, flag: "wx" }); renameSync(pending, output); }
    finally { rmSync(pending, { force: true }); }
  }
  function capture(phase) {
    requireValue(["baseline", "final"].includes(phase), "INVALID_OBSERVATION_PHASE");
    const snapshot = { binding: expected, phase, observationStatus: "unavailable", observedAt: new Date().toISOString(),
      daemon: null, job: null, service: null, witnessId: null, containers: [], errors: [] };
    try {
      requireValue(phase === "baseline" ? evidence.baseline === null : evidence.final === null, "INVALID_OBSERVATION_ORDER");
      const source = io.source();
      requireValue(source.commit === expected.commit && source.tree === expected.tree, "SOURCE_BINDING_CHANGED");
      const names = [...context.containers];
      requireValue(names.length > 0 && names.length <= 16 && new Set(names).size === names.length
        && names.every(name => typeof name === "string" && name.startsWith(expected.run) && /^[a-zA-Z0-9_.-]{1,128}$/.test(name)), "INVALID_OWNED_NAMES");
      const docker = args => context.docker(args, { timeout: 10000, maxBuffer: maxBytes, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      snapshot.daemon = daemonObservation(JSON.parse(docker(["info", "--format", "{{json .}}"] )));
      const listed = docker(["ps", "--all", "--quiet", "--no-trunc"]).trim().split("\n").filter(Boolean);
      const raw = JSON.parse(docker(["inspect", ...names]));
      requireValue(Array.isArray(raw) && raw.length === names.length, "CONTAINER_INSPECTION_UNAVAILABLE");
      snapshot.containers = names.map(name => {
        const role = name.slice(expected.run.length + 1);
        const expectedImage = expected.run.startsWith("atc-isolation-")
          ? ({ db: images.postgres, auth: images.auth, "rest-main": images.rest, "rest-rag": images.rest, redis: images.redis })[role]
          : context.witnessImage;
        return containerObservation(raw.find(value => value.Name === `/${name}`), name, expected.run, expectedImage);
      });
      requireValue(listed.length === snapshot.containers.length && listed.every(id => snapshot.containers.some(value => value.id === id)), "FOREIGN_OR_REUSED_DAEMON");
      const witness = snapshot.containers.find(value => value.name === `${expected.run}-db` || value.name === expected.run);
      requireValue(witness && /(?:supabase\/postgres|pgvector\/pgvector)(?::[^@]+)?@sha256:[0-9a-f]{64}$/.test(witness.image), "LIVE_POSTGRES_WITNESS_UNAVAILABLE");
      snapshot.witnessId = witness.id;
      const jobChallenge = io.nonce();
      snapshot.job = parseCgroupObservation(io.local(jobChallenge), jobChallenge);
      const serviceChallenge = io.nonce();
      snapshot.service = parseCgroupObservation(docker(["exec", witness.id, "sh", "-c", cgroupProbeScript, "--", serviceChallenge]), serviceChallenge);
      requireValue(snapshot.service.identity.hostname === witness.id.slice(0, 12), "WITNESS_PROCESS_IDENTITY_MISMATCH");
      const after = daemonObservation(JSON.parse(docker(["info", "--format", "{{json .}}"] )));
      requireValue(same(snapshot.daemon, after), "DAEMON_CHANGED_DURING_OBSERVATION");
      const stillLive = JSON.parse(docker(["inspect", witness.id]));
      requireValue(stillLive.length === 1 && stillLive[0]?.Id === witness.id && stillLive[0]?.State?.Running === true
        && stillLive[0]?.State?.Pid === witness.pidInDaemonNamespace && stillLive[0]?.State?.StartedAt === witness.state.startedAt
        && stillLive[0]?.Config?.Labels?.["atc.owned-isolation"] === expected.run, "WITNESS_CHANGED_DURING_OBSERVATION");
      snapshot.containers.find(value => value.id === witness.id).membership = "directly-measured-live-postgres-cgroup-parent";
      snapshot.observationStatus = "observed";
    } catch (error) { snapshot.errors.push(safeError(error)); }
    snapshot.result = evaluateOwnedResourceBounds(snapshot, phase === "final" ? evidence.baseline : null);
    if (phase === "final" && evidence.baseline === null) {
      snapshot.errors.push("BASELINE_UNAVAILABLE", ...(baselineReadError ? [baselineReadError] : []));
      snapshot.result.errors.push(...snapshot.errors.filter(code => !snapshot.result.errors.includes(code)));
    }
    if (snapshot.errors.length) { snapshot.result.passed = false; snapshot.result.status = "rejected"; }
    evidence[phase] = snapshot;
    evidence.passed = phase === "final" && evidence.baseline?.result?.passed === true && snapshot.result.passed;
    write();
    return { ...snapshot.result, passed: snapshot.result.passed, evidence: snapshot };
  }
  return { capture, get evidence() { return evidence; }, output };
}

if (process.argv[1] && moduleUrl.href === pathToFileURL(realpathSync(process.argv[1])).href) {
  let temporary;
  try {
    const [mode, phase] = process.argv.slice(2);
    requireValue(process.argv.length === 4 && mode === "e2e" && ["baseline", "final"].includes(phase), "INVALID_RESOURCE_COMMAND");
    const root = path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../..");
    const source = checkedSource(root, process.env.CI_COMMIT_SHA);
    const jobId = process.env.CI_JOB_ID;
    const run = process.env.ATC_E2E_RESOURCE_RUN;
    temporary = mkdtempSync(path.join(tmpdir(), "atc-resource-client-"));
    const docker = (args, options) => execFileSync("docker", ["--config", temporary, "--host", endpoint, ...args], {
      ...options, env: { PATH: process.env.PATH, HOME: temporary, LANG: "C", DOCKER_HOST: endpoint, DOCKER_TLS_CERTDIR: "" },
    });
    const resource = createOwnedResourceBounds({ root, ...source, jobId, run, containers: [run], witnessImage: process.env.ATC_PGVECTOR_IMAGE, docker, resume: phase === "final" });
    if (!resource.capture(phase).passed) fail("RESOURCE_CONTAINMENT_REJECTED");
  } catch (error) {
    console.error(`ERROR: owned resource evidence rejected (${safeError(error)}).`);
    process.exitCode = 1;
  } finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); }
}
