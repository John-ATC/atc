import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { images } from "./owned-isolation-config.mjs";

const modulePath = process.env.ATC_RESOURCE_PROOF_MODULE || path.join(import.meta.dirname, "owned-resource-bounds.mjs");
const { createOwnedResourceBounds, parseCgroupObservation, evaluateOwnedResourceBounds, resourcePolicy, cgroupProbeScript, counterDiagnosticLines, counterDiagnosticVocabulary } = await import(pathToFileURL(modulePath).href);
const fixture = mkdtempSync(path.join(tmpdir(), "atc-resource-proof-"));
const binding = { commit: "a".repeat(40), tree: "b".repeat(40), jobId: "1234", run: "atc-isolation-1234-abcdef123456" };
const id = "c".repeat(64);
const secret = "PRIVATE_SENTINEL_MUST_NEVER_APPEAR";
let cases = 0;
let reversionCount = 0;
let sequence = 0;
const outerServiceId = "a".repeat(64);
function parentRaw() {
  let text = `parentState=observed\nmount=50 44 0:30 /../../atc-owned-services /run/atc-service-pids ro,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw\nparent.child.name=${outerServiceId}\nparent.finalChild=${outerServiceId}\n`;
  for (const [prefix, inode, limit, descendants] of [["parent.", 150, "512", 1], ["parent.child.", 200, "max", 0]]) {
    for (const [key, value] of [["filesystemMagic", "63677270"], ["device", 30], ["inode", inode], ["finalDevice", 30], ["finalInode", inode],
      ["pids.max", limit], ["pids.current", 20], ["pids.peak", 25], ["pids.events", "max 0"],
      ["cgroup.events", "populated 1"], ["cgroup.events", "frozen 0"], ["cgroup.stat", `nr_descendants ${descendants}`], ["cgroup.stat", "nr_dying_descendants 0"]])
      text += `${prefix}${key}=${value}\n`;
  }
  return text;
}
function raw(challenge, kind = "service") {
  return `challenge=${challenge}\nhostname=${kind === "service" ? id.slice(0, 12) : "dddddddddddd"}\nbootId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\nnamespace=cgroup:[${kind === "service" ? 456 : 123}]\nfilesystemMagic=63677270\ndevice=30\ninode=${kind === "service" ? 200 : 100}\nselfMembership=0::/\ninitMembership=0::/\nmount=45 44 0:30 / /sys/fs/cgroup ro,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw\nmemory.max=${kind === "service" ? 2147483648 : 3221225472}\nmemory.swap.max=0\nmemory.current=32768\nmemory.peak=65536\nmemory.events=low 0\nmemory.events=high 0\nmemory.events=max 0\nmemory.events=oom 0\nmemory.events=oom_kill 0\nmemory.events=oom_group_kill 0\npids.max=max\npids.current=20\npids.peak=25\npids.events=max 0\ncpu.max=${kind === "service" ? 100000 : 300000} 100000\ncpu.stat=usage_usec 10\ncpu.stat=user_usec 5\ncpu.stat=system_usec 5\ncpu.stat=nr_periods 1\ncpu.stat=nr_throttled 0\ncpu.stat=throttled_usec 0\nSwapTotal:=0\nSwapFree:=0\n${kind === "job" ? parentRaw() : "parentState=absent\n"}`;
}
function inspected(role = "db") {
  const mib = { db: 768, auth: 128, storage: 384, "rest-main": 128, "rest-rag": 128, redis: 64 }[role];
  return { Id: role === "db" ? id : ({ auth: "e", storage: "3", "rest-main": "f", "rest-rag": "1", redis: "2" })[role].repeat(64),
    Name: `${"/" + binding.run}-${role}`, Image: "9".repeat(64), RestartCount: 0,
    Config: { Image: ({ db: images.postgres, auth: images.auth, storage: images.storage, "rest-main": images.rest, "rest-rag": images.rest, redis: images.redis })[role],
      Labels: { "atc.owned-isolation": binding.run }, Env: [secret], Cmd: [secret] },
    State: { Running: true, Dead: false, Restarting: false, OOMKilled: false, Pid: 50, ExitCode: 0, StartedAt: "2026-10-11T16:00:00.000000000Z", Error: secret },
    HostConfig: { Memory: mib * 1048576, MemorySwap: mib * 1048576, NanoCpus: 1e9, PidsLimit: 128,
      Privileged: false, CgroupParent: "", CgroupnsMode: "private", PidMode: "", IpcMode: "private", UsernsMode: "",
      CapAdd: null, Devices: [], DeviceRequests: [], Binds: null, VolumesFrom: null }, Mounts: [] };
}
function info() {
  return { ID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", Name: "abababababab", Architecture: "aarch64", CgroupDriver: "none", CgroupVersion: "2",
    SecurityOptions: ["name=rootless", "name=seccomp,profile=builtin"], MemoryLimit: false, SwapLimit: false, CpuCfsPeriod: false,
    CpuCfsQuota: false, PidsLimit: false, Unrelated: secret };
}
function setup(options = {}) {
  const root = mkdtempSync(path.join(fixture, "case-"));
  const state = { phase: "baseline", items: options.all ? ["db", "auth", "storage", "rest-main", "rest-rag", "redis"].map(inspected) : [inspected()], calls: [] };
  const context = { root, ...binding, get containers() { return state.items.map(value => value.Name.slice(1)); }, docker(args, configuration) {
    state.calls.push(args);
    assert.ok(configuration.timeout <= 10000);
    assert.ok(configuration.maxBuffer <= 131072);
    if (args[0] === "info") {
      const value = info(); options.info?.(value, state);
      return JSON.stringify(value);
    }
    if (args[0] === "ps") return state.items.map(value => value.Id).join("\n") + (options.foreign ? "\n" + "0".repeat(64) : "");
    if (args[0] === "inspect") {
      const value = structuredClone(state.items.filter(item => args.slice(1).some(name => name === item.Id || "/" + name === item.Name))); options.inspect?.(value, state);
      return JSON.stringify(value);
    }
    if (args[0] === "exec") {
      assert.equal(args[1], id);
      assert.equal(args[2], "sh");
      assert.equal(args.at(-2), "--");
      const value = raw(args.at(-1));
      return options.service ? options.service(value, state) : value;
    }
    assert.fail("Unexpected Docker action");
  } };
  const effect = { source: () => ({ commit: binding.commit, tree: binding.tree }), nonce: () => (++sequence).toString(16).padStart(64, "0"),
    local: challenge => options.job ? options.job(raw(challenge, "job"), state) : raw(challenge, "job") };
  const resource = createOwnedResourceBounds(context, effect);
  return { root, resource, state, context, effect };
}
function rejection(options, phase = "baseline", expected = null) {
  const test = setup(options);
  if (phase === "final") { assert.equal(test.resource.capture("baseline").passed, true); test.state.phase = "final"; }
  const result = test.resource.capture(phase);
  assert.equal(result.passed, false, `Expected rejection: ${JSON.stringify(result.evidence.errors)}`);
  if (expected !== null) assert.ok(result.errors.includes(expected) || result.evidence.errors.includes(expected),
    `Expected ${expected}: ${JSON.stringify({ result: result.errors, observation: result.evidence.errors })}`);
  assert.equal(test.resource.evidence.passed, false);
  const saved = readFileSync(test.resource.output, "utf8");
  assert.equal(saved.includes(secret), false);
  cases++;
}
// Execute the production shell with only its OS paths/stat transport mapped to
// local fixtures. No container, cgroup mutation or live service is involved.
function probeFixture(kind = "job", options = {}) {
  const directory = mkdtempSync(path.join(fixture, "probe-")), bin = path.join(directory, "bin");
  const groups = new Map();
  for (const line of raw("a".repeat(64), kind).trimEnd().split("\n")) {
    const at = line.indexOf("="), key = line.slice(0, at);
    groups.set(key, [...(groups.get(key) ?? []), line.slice(at + 1)]);
  }
  const save = (name, text) => { const filename = path.join(directory, name); mkdirSync(path.dirname(filename), { recursive: true }); writeFileSync(filename, text); };
  const files = { "proc/sys/kernel/hostname": groups.get("hostname"), "proc/sys/kernel/random/boot_id": groups.get("bootId"),
    "proc/self/cgroup": groups.get("selfMembership"), "proc/1/cgroup": groups.get("initMembership"),
    "proc/self/mountinfo": groups.get("mount").map(line => line.replaceAll("/sys/", directory + "/sys/").replaceAll("/run/", directory + "/run/")),
    "proc/meminfo": ["SwapTotal: 0 kB", "SwapFree: 0 kB"] };
  for (const [name, values] of Object.entries(files)) save(name, values.join("\n") + "\n");
  mkdirSync(path.join(directory, "proc/self/ns")); symlinkSync(groups.get("namespace")[0], path.join(directory, "proc/self/ns/cgroup"));
  for (const [key, values] of groups) {
    if (/^(?:memory\.|pids\.|cpu\.)/.test(key)) save("sys/fs/cgroup/" + key, values.join("\n") + "\n");
    for (const [prefix, target] of [["parent.", "run/atc-service-pids/"], ["parent.child.", "run/atc-service-pids/" + outerServiceId + "/"]]) {
      const name = key.slice(prefix.length);
      if (key.startsWith(prefix) && /^(?:pids\.|cgroup\.)/.test(name)) save(target + name, values.join("\n") + "\n");
    }
  }
  mkdirSync(bin);
  writeFileSync(path.join(bin, "stat"), `#!${process.execPath}\nconst path = require('node:path'); const args = process.argv.slice(2), target = args.at(-1); const root = ${JSON.stringify(directory)}; const relative = path.relative(root, target); const identities = {'sys/fs/cgroup': ${kind === "job" ? 100 : 200}, 'run/atc-service-pids': 150, ['run/atc-service-pids/' + ${JSON.stringify(outerServiceId)}]: 200}; if (!Object.hasOwn(identities, relative)) process.exit(71); const format = args[args.indexOf('-c')+1]; require('node:fs').appendFileSync(path.join(root, 'stat-calls.jsonl'), JSON.stringify({ format, relative }) + '\\n'); if(format === '%T') console.log(${JSON.stringify(options.name ?? 'cgroup2fs')}); else if(format === '%t') { const magic = ${JSON.stringify(options.magic ?? {})}; console.log(Object.hasOwn(magic, relative) ? magic[relative] : '63677270'); } else if(format === '%d') console.log('30'); else if(format === '%i') console.log(identities[relative]); else process.exit(72);\n`, { mode: 0o755 });
  const run = (mode = kind) => {
    const script = cgroupProbeScript.replace(/(?<![A-Za-z0-9_/])\/(?:proc|sys|run)(?=\/|\b)/g, value => directory + value);
    const result = spawnSync("sh", ["-c", script, "--", "a".repeat(64), mode], { encoding: "utf8", timeout: 5000, maxBuffer: 131072, env: { PATH: bin + ":/usr/bin:/bin", LANG: "C" } });
    assert.equal(result.error, undefined);
    return { ...result, stdout: result.stdout.replaceAll(directory, "") };
  };
  return { directory, save, run, statCalls: () => readFileSync(path.join(directory, "stat-calls.jsonl"), "utf8").trimEnd().split("\n").map(line => JSON.parse(line)) };
}

try {
  const syntax = spawnSync("sh", ["-n"], { input: cgroupProbeScript, encoding: "utf8", timeout: 5000 });
  assert.equal(syntax.status, 0, "The exact production probe must be valid shell.");
  const native = probeFixture();
  const nativeResult = native.run();
  assert.equal(nativeResult.status, 0, nativeResult.stderr);
  let nativeObservation;
  assert.doesNotThrow(() => { nativeObservation = parseCgroupObservation(nativeResult.stdout, "a".repeat(64), "job"); }, "The actual producer must supply every required ancestor measurement.");
  assert.equal(nativeObservation.servicePidParent.pids.value, 512);
  assert.equal(nativeObservation.servicePidParent.descendant.inode, 200);
  assert.equal(nativeObservation.servicePidParent.descendant.name, outerServiceId);
  assert.equal(nativeResult.stdout.includes("cgroup.procs"), false, "An invisible PID list must not stand in for structural ancestry.");
  const nativeCollected = setup({ job: value => nativeResult.stdout.replace("challenge=" + "a".repeat(64), value.split("\n")[0]) });
  assert.equal(nativeCollected.resource.capture("baseline").passed, true, "The actual shell's parent measurement must reach acceptance.");
  cases++;
  const serviceProbe = probeFixture("service");
  const serviceResult = serviceProbe.run();
  assert.equal(serviceResult.status, 0, serviceResult.stderr);
  assert.equal(parseCgroupObservation(serviceResult.stdout, "a".repeat(64)).servicePidParent, null);
  assert.notEqual(native.run("service").status, 0, "The service must not receive the ancestor interface."); cases++;
  // The pinned PostgreSQL stat renders the genuine cgroup2 magic as UNKNOWN
  // with %T. Exercise that native behavior through the exact production shell.
  for (const name of ["cgroup2fs", "UNKNOWN"]) {
    const probes = { job: probeFixture("job", { name }), service: probeFixture("service", { name }) };
    const observations = {};
    for (const [kind, probe] of Object.entries(probes)) {
      const result = probe.run();
      assert.equal(result.status, 0, result.stderr);
      observations[kind] = result.stdout;
      assert.doesNotThrow(() => parseCgroupObservation(result.stdout, "a".repeat(64), kind));
      assert.deepEqual(probe.statCalls().filter(call => call.format === "%t").map(call => call.relative),
        kind === "job" ? ["sys/fs/cgroup", "run/atc-service-pids", "run/atc-service-pids/" + outerServiceId] : ["sys/fs/cgroup"],
        "Every filesystem identity must come from a native numeric stat measurement.");
      assert.equal(probe.statCalls().some(call => call.format === "%T"), false, "Human filesystem names must not decide acceptance.");
      cases++;
    }
    const collected = setup(Object.fromEntries(Object.entries(observations).map(([kind, text]) =>
      [kind, value => text.replace("challenge=" + "a".repeat(64), value.split("\n")[0])])));
    assert.equal(collected.resource.capture("baseline").passed, true);
    collected.state.phase = "final";
    const restored = createOwnedResourceBounds({ ...collected.context, resume: true }, collected.effect);
    assert.equal(restored.capture("final").passed, true, "Numeric native identity must survive saved-baseline reconstruction and final collection.");
    assert.equal(restored.evidence.final.job.servicePidParent.filesystem, "cgroup2fs");
    assert.equal(restored.evidence.final.job.servicePidParent.descendant.filesystem, "cgroup2fs");
    assert.equal(readFileSync(restored.output, "utf8").includes("UNKNOWN"), false);
    cases++;
  }
  for (const [kind, relative, field] of [
    ["job", "sys/fs/cgroup", "filesystemMagic"], ["service", "sys/fs/cgroup", "filesystemMagic"],
    ["job", "run/atc-service-pids", "parent.filesystemMagic"],
    ["job", "run/atc-service-pids/" + outerServiceId, "parent.child.filesystemMagic"],
  ]) {
    const wrong = probeFixture(kind, { name: "cgroup2fs", magic: { [relative]: "27e0eb" } }).run();
    assert.equal(wrong.status, 0, wrong.stderr);
    assert.throws(() => parseCgroupObservation(wrong.stdout, "a".repeat(64), kind), "A plausible human name must not admit another filesystem magic.");
    cases++;
    const line = `${field}=63677270\n`;
    for (const replacement of ["UNKNOWN", "cgroup2fs", "27e0eb", "1021994", "ef53", "0x63677270", "63677270 ", "063677270", ""]
      .map(value => `${field}=${value}\n`).concat(["", line + line])) {
      for (const phase of ["baseline", "final"])
        rejection({ [kind]: (value, state) => state.phase === phase ? value.replace("\n" + line, "\n" + replacement) : value }, phase);
    }
  }
  for (const mutation of [
    target => { rmSync(path.join(target.directory, "run/atc-service-pids/pids.max")); },
    target => { rmSync(path.join(target.directory, "run/atc-service-pids/pids.events")); },
    target => { mkdirSync(path.join(target.directory, "run/atc-service-pids", "f".repeat(64))); },
    target => { const original = path.join(target.directory, "run/atc-service-pids/pids.max"); rmSync(original); symlinkSync("/dev/null", original); },
    target => { const original = path.join(target.directory, "run/atc-service-pids"), hidden = path.join(target.directory, "run/hidden-parent"); renameSync(original, hidden); symlinkSync(hidden, original); },
  ]) {
    const damaged = probeFixture(); mutation(damaged); const result = damaged.run();
    if (result.status === 0) assert.throws(() => parseCgroupObservation(result.stdout, "a".repeat(64), "job"));
    else assert.notEqual(result.status, 0);
    cases++;
  }
  const test = setup({ all: true });
  assert.equal(test.resource.capture("baseline").passed, true);
  test.state.phase = "final";
  assert.equal(test.resource.capture("final").passed, true);
  assert.equal(test.resource.evidence.passed, true);
  assert.equal(test.resource.evidence.runtimeAcceptance, false);
  assert.equal(test.resource.evidence.policy.childEnforcement, false);
  assert.equal(test.resource.evidence.final.daemon.childEnforcement, false);
  assert.equal(test.resource.evidence.final.containers.length, 6);
  assert.equal(test.state.calls.filter(value => value[0] === "exec").length, 2);
  assert.equal(test.resource.evidence.final.containers[2].membership, "inferred-from-verified-ordinary-launch-in-current-rootless-driver-none-daemon");
  assert.equal(readFileSync(test.resource.output, "utf8").includes(secret), false);
  assert.equal(test.resource.evidence.final.job.limits.pids.status, "unbounded");
  assert.equal(resourcePolicy.service.memoryBytes, 2147483648);
  assert.equal(resourcePolicy.service.minimumBaselineHeadroomBytes, 268435456);
  assert.equal(resourcePolicy.job.memoryBytes, 3221225472);

  rejection({ service: value => value.replace("memory.max=2147483648", "memory.max=1610612736") }, "baseline", "SERVICE_MEMORY_LIMIT_REJECTED");
  for (const kind of ["job", "service"]) rejection({ [kind]: (value, state) => state.phase === "final"
    ? value.replace("memory.events=max 0", "memory.events=max 1") : value }, "final", `${kind.toUpperCase()}_MEMORY_MAX_EVENTS_INCREASED`);
  for (const kind of ["job", "service"]) rejection({ [kind]: (value, state) => state.phase === "final"
    ? value.split("\n").filter(line => line !== "memory.events=max 0").join("\n") + "\n" : value }, "final", "COUNTERS_UNAVAILABLE");
  const headroomBoundary = setup({ service: value => value.replace("memory.current=32768", "memory.current=1879048192") });
  assert.equal(headroomBoundary.resource.capture("baseline").passed, true, "The exact 256 MiB pre-auth headroom boundary is accepted."); cases++;
  rejection({ service: value => value.replace("memory.current=32768", "memory.current=1879048193") }, "baseline", "SERVICE_BASELINE_HEADROOM_REJECTED");
  const staleFinalLimit = setup({ service: (value, state) => state.phase === "final"
    ? value.replace("memory.max=2147483648", "memory.max=1610612736") : value });
  assert.equal(staleFinalLimit.resource.capture("baseline").passed, true);
  staleFinalLimit.state.phase = "final";
  assert.equal(staleFinalLimit.resource.capture("final").passed, false);
  assert.ok(staleFinalLimit.resource.evidence.final.result.errors.includes("SERVICE_MEMORY_LIMIT_REJECTED")); cases++;

  assert.equal(test.resource.evidence.final.service.limits.pids.status, "unbounded", "Direct max remains an explicit raw observation.");
  for (const kind of ["job", "service"]) for (const value of [undefined, -1, 1.5]) {
    const invalidMaxSnapshot = structuredClone(test.resource.evidence.final);
    if (value === undefined) delete invalidMaxSnapshot[kind].memoryEvents.max;
    else invalidMaxSnapshot[kind].memoryEvents.max = value;
    const result = evaluateOwnedResourceBounds(invalidMaxSnapshot, null);
    assert.ok(result.errors.includes(`${kind.toUpperCase()}_MEMORY_MAX_COUNTER_UNAVAILABLE`),
      `The baseline-null evaluator must reject ${kind} memory.events max=${String(value)}.`); cases++;
  }
  assert.deepEqual(test.resource.evidence.final.result.servicePidContainment, { status: "proven-inherited-upper-bound", upperBound: 512,
    tightestLimitKnown: false, method: "live-service-object-is-sole-descendant-of-authenticated-read-only-parent" });
  assert.notEqual(test.resource.evidence.final.job.identity.namespace, test.resource.evidence.final.service.identity.namespace,
    "Different private namespaces are expected; live device/inode decides ancestry.");
  const withoutParent = value => value.split("\n").filter(line => !line.startsWith("parent") && !line.includes(" /run/atc-service-pids ")).join("\n") + "parentState=absent\n";
  const absent = setup({ job: withoutParent });
  assert.equal(absent.resource.capture("baseline").passed, false);
  assert.ok(absent.resource.evidence.baseline.result.errors.includes("SERVICE_PID_LIMIT_REJECTED"), "Direct max without ancestry still fails the original PID gate."); cases++;
  for (const [from, to] of [
    ["parent.pids.max=512", "parent.pids.max=max"], ["parent.pids.max=512", "parent.pids.max=513"],
    ["parent.pids.max=512", "parent.pids.max=0"], ["parent.pids.max=512", "parent.pids.max=unavailable"],
    ["parent.pids.max=512", "parent.pids.max=0512"], ["parent.pids.max=512", "parent.pids.max=" + secret],
    ["parent.pids.max=512\n", ""], ["parent.pids.max=512", "parent.pids.max=512\nparent.pids.max=512"],
    ["parent.filesystemMagic=63677270", "parent.filesystemMagic=1021994"], ["parent.child.filesystemMagic=63677270", "parent.child.filesystemMagic=ef53"],
    ["parent.finalInode=150", "parent.finalInode=151"], ["parent.child.finalInode=200", "parent.child.finalInode=201"],
    ["parent.pids.events=max 0", "parent.pids.events=max 1"], ["parent.child.pids.events=max 0", "parent.child.pids.events=max 1"],
    ["parent.pids.events=max 0\n", ""], ["parent.child.pids.events=max 0\n", ""],
    ["parent.cgroup.stat=nr_descendants 1", "parent.cgroup.stat=nr_descendants 2"],
    ["parent.cgroup.stat=nr_dying_descendants 0", "parent.cgroup.stat=nr_dying_descendants 1"],
    ["parent.child.cgroup.stat=nr_descendants 0", "parent.child.cgroup.stat=nr_descendants 1"],
    ["parent.child.cgroup.stat=nr_dying_descendants 0", "parent.child.cgroup.stat=nr_dying_descendants 1"],
    ["parent.cgroup.events=populated 1", "parent.cgroup.events=populated 0"], ["parent.cgroup.events=frozen 0", "parent.cgroup.events=frozen 1"],
    ["parent.child.cgroup.events=populated 1", "parent.child.cgroup.events=populated 0"], ["parent.child.cgroup.events=frozen 0", "parent.child.cgroup.events=frozen 1"],
    ["parent.pids.current=20", "parent.pids.current=0"], ["parent.pids.current=20", "parent.pids.current=513"], ["parent.pids.peak=25", "parent.pids.peak=513"],
    ["parent.child.pids.current=20", "parent.child.pids.current=513"], ["parent.child.pids.peak=25", "parent.child.pids.peak=19"],
    [" /../../atc-owned-services ", " /../../another-parent "], [" /../../atc-owned-services ", " /../../../atc-owned-services "],
    [" /run/atc-service-pids ", " /run/another-parent "], ["mount=50 44", "mount=45 44"],
    ["/run/atc-service-pids ro,nosuid", "/run/atc-service-pids rw,nosuid"],
    ["/run/atc-service-pids ro,nosuid,nodev", "/run/atc-service-pids ro,nosuid"],
    ["/run/atc-service-pids ro,nosuid", "/run/atc-service-pids ro,ro,nosuid"],
    [" - cgroup2 cgroup2 ", " shared:42 - cgroup2 cgroup2 "], [" - cgroup2 cgroup2 ", " - tmpfs tmpfs "],
    ["bootId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "bootId=ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee"],
    ["inode=100", "inode=150"],
  ]) for (const phase of ["baseline", "final"])
    rejection({ job: (value, state) => state.phase === phase ? value.replace(from, to) : value }, phase);
  for (const change of [
    value => value.replace("parent.child.inode=200", "parent.child.inode=201").replace("parent.child.finalInode=200", "parent.child.finalInode=201"),
    value => value.replace("parent.device=30", "parent.device=31").replace("parent.finalDevice=30", "parent.finalDevice=31"),
    value => value + "mount=51 44 0:30 /../../atc-owned-services /run/atc-service-pids ro,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw\n",
    value => value + "mount=51 44 0:30 / /other-cgroup ro,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw\n",
    value => value + "mount=51 44 0:31 / /run/atc-service-pids/pids.max ro,nosuid,nodev,noexec,relatime - tmpfs tmpfs rw\n",
    value => value + `parent.child.name=${"f".repeat(64)}\n`,
    value => value.replace("parent.pids.events=max 0", "parent.pids.events=max 1").replace("cgroup2 rw\n", "cgroup2 rw,pids_localevents\n"),
    value => value.replace("parent.child.pids.events=max 0", "parent.child.pids.events=max 1").replace("cgroup2 rw\n", "cgroup2 rw,pids_localevents\n"),
  ]) rejection({ job: change });
  for (const change of [
    value => value.replace("parent.inode=150", "parent.inode=151").replace("parent.finalInode=150", "parent.finalInode=151"),
    value => value.replaceAll(outerServiceId, "e".repeat(64)),
    value => value.replace("mount=50 44", "mount=51 44"),
    value => value.replace("parent.pids.max=512", "parent.pids.max=256"),
    value => value.replace("parent.pids.peak=25", "parent.pids.peak=24"),
    value => value.replace("parent.child.pids.peak=25", "parent.child.pids.peak=24"),
    value => value.replace("cgroup2 rw\n", "cgroup2 rw,pids_localevents\n"),
    withoutParent,
  ]) rejection({ job: (value, state) => state.phase === "final" ? change(value) : value }, "final");
  rejection({ service: value => value.replace("parentState=absent\n", parentRaw()) });
  rejection({ service: value => value.replace("pids.current=20", "pids.current=513").replace("pids.peak=25", "pids.peak=514") });
  for (const kind of ["job", "service"]) for (const peak of ["24", "unavailable"])
    rejection({ [kind]: (value, state) => state.phase === "final" ? value.replace("pids.peak=25", "pids.peak=" + peak) : value }, "final");
  const parentCounterReset = structuredClone(test.resource.evidence.baseline);
  parentCounterReset.job.servicePidParent.events.max = 1;
  assert.ok(evaluateOwnedResourceBounds(test.resource.evidence.final, parentCounterReset).errors.includes("SERVICE_PID_ANCESTOR_COUNTERS_CHANGED")); cases++;
  for (const options of [
    { job: value => value.replace(" /../../atc-owned-services ", " /atc-owned-services ") },
    { service: value => value.replace("/sys/fs/cgroup ro,nosuid", "/sys/fs/cgroup rw,nosuid") },
    { job: value => value.replaceAll("cgroup2 rw\n", "cgroup2 rw,pids_localevents\n") },
    { job: value => value.replace("parent.pids.max=512", "parent.pids.max=256") },
    { job: value => value.replaceAll("pids.peak=25", "pids.peak=unavailable") },
    { job: value => value.replace("parent.child.pids.max=max", "parent.child.pids.max=128"), service: value => value.replace("pids.max=max", "pids.max=128") },
  ]) {
    const positive = setup(options);
    assert.equal(positive.resource.capture("baseline").passed, true);
    positive.state.phase = "final";
    const restored = createOwnedResourceBounds({ ...positive.context, resume: true }, positive.effect);
    assert.equal(restored.capture("final").passed, true, "Valid inherited-limit variants must survive saved reconstruction."); cases++;
  }

  // Read-only Linux 6.8.0-100-generic VM snapshot; vocabulary evidence, not the failed job's cgroup.
  const capturedCpuStat = "usage_usec 17826581000\nuser_usec 14151772000\nsystem_usec 3674809000\ncore_sched.force_idle_usec 0\nnr_periods 0\nnr_throttled 0\nthrottled_usec 0\nnr_bursts 0\nburst_usec 0\n";
  const withCapturedCpu = value => value.replace(/^cpu\.stat=.*\n/gm, "") + capturedCpuStat.trimEnd().split("\n").map(row => `cpu.stat=${row}\n`).join("");
  const challenge = "a".repeat(64), plain = raw(challenge);
  let observed;
  assert.doesNotThrow(() => { observed = parseCgroupObservation(withCapturedCpu(plain), challenge); }, "Actual kernel counter vocabulary must be accepted.");
  assert.deepEqual(observed.cpuStat, { usage_usec: 17826581000, user_usec: 14151772000, system_usec: 3674809000, nr_periods: 0, nr_throttled: 0, throttled_usec: 0 }, "Actual kernel counter rows must retain exactly the reviewed CPU fields."); cases++;
  const observedRun = setup({ job: withCapturedCpu, service: withCapturedCpu });
  assert.equal(observedRun.resource.capture("baseline").passed, true, "The actual kernel counter vocabulary must pass baseline collection.");
  const capturedBaseline = JSON.parse(readFileSync(observedRun.resource.output, "utf8"));
  observedRun.state.phase = "final";
  const observedResume = createOwnedResourceBounds({ ...observedRun.context, resume: true }, observedRun.effect);
  assert.equal(observedResume.capture("final").passed, true, "The same vocabulary must pass final collection after strict saved-baseline validation.");
  for (const key of ["core_sched.force_idle_usec", "nr_bursts", "burst_usec"])
    assert.equal(readFileSync(observedResume.output, "utf8").includes(key), false, "Unreviewed counter names must never enter artifacts.");
  cases++;
  const savedWithExtra = structuredClone(capturedBaseline);
  savedWithExtra.baseline.service.cpuStat["core_sched.force_idle_usec"] = 0;
  writeFileSync(observedResume.output, JSON.stringify(savedWithExtra));
  let rejectedExtra;
  assert.doesNotThrow(() => { rejectedExtra = createOwnedResourceBounds({ ...observedRun.context, resume: true }, observedRun.effect); }, "Invalid saved counters must leave final diagnostics reachable.");
  assert.equal(rejectedExtra.capture("final").passed, false, "Live ignored counters cannot expand the saved-evidence schema.");
  assert.equal(rejectedExtra.evidence.baseline, null); assert.ok(rejectedExtra.evidence.final.job);
  assert.ok(rejectedExtra.evidence.final.errors.includes("UNRECOGNIZED_BASELINE_FIELD"));
  assert.equal(readFileSync(rejectedExtra.output, "utf8").includes("core_sched.force_idle_usec"), false); cases++;
  const parseRejects = (value, code) => {
    assert.throws(() => parseCgroupObservation(value, challenge), error => error.code === code, "Invalid kernel counter input must fail at the production parser."); cases++;
  };
  for (const [field, required] of [["memory.events", ["max", "oom", "oom_kill"]], ["pids.events", ["max"]], ["cpu.stat", Object.keys(observed.cpuStat)]]) {
    for (const key of ["future_counter2", "core_sched.force_idle_usec", "a".repeat(64)]) {
      assert.deepEqual(parseCgroupObservation(plain + `${field}=${key} 0\n`, challenge), parseCgroupObservation(plain, challenge), "Valid ignored counters must leave the retained schema unchanged."); cases++;
      parseRejects(plain + `${field}=${key} 0\n${field}=${key} 1\n`, "INVALID_COUNTER");
    }
    for (const key of required) {
      parseRejects(plain.split("\n").filter(row => !row.startsWith(`${field}=${key} `)).join("\n"), "COUNTERS_UNAVAILABLE");
      parseRejects(plain + `${field}=${key} 0\n`, "INVALID_COUNTER");
    }
    for (const key of ["core..idle", ".idle", "idle.", "idle.0value", "core/idle", "core:idle", "CORE", "a".repeat(65), "private\u0000name"])
      parseRejects(plain + `${field}=${key} 0\n`, "INVALID_COUNTER");
    for (const value of ["-1", "+1", "01", "1.5", "1e3", "NaN", "unavailable", "9007199254740992", "10000000000000000", ""])
      parseRejects(plain + `${field}=core_sched.force_idle_usec ${value}\n`, value === "" ? "INVALID_COUNTER" : "INVALID_NUMERIC_MEASUREMENT");
    for (const row of ["counter", "counter 0 extra", " counter 0", "counter 0 "])
      parseRejects(plain + `${field}=${row}\ncpu.stat=valid_extra_after 0\n`, "INVALID_COUNTER");
  }
  for (const field of ["memory.events", "pids.events", "cpu.stat"])
    rejection({ service: (value, state) => state.phase === "final" ? value + `${field}=extra_counter 0\n${field}=extra_counter 1\n` : value }, "final");

  // Diagnostic classification (#564). Every rejection above keeps its code and stays a rejection;
  // these controls prove it now also says WHICH source/group/subkind, as closed-set values only,
  // at the parser, the collector, the saved artifact and the saved-baseline resume.
  const groupOf = { "memory.events": "memory_events", "pids.events": "pids_events", "cpu.stat": "cpu_stat" };
  const requiredOf = { "memory.events": "max", "pids.events": "max", "cpu.stat": "usage_usec" };
  const without = (text, prefix) => text.split("\n").filter(row => !row.startsWith(prefix)).join("\n");
  // [subkind, expected code, mutation of an otherwise-valid observation]
  const injections = field => [
    ["invalid_identifier", "INVALID_COUNTER", text => text + `${field}=CORE 0\n`],
    ["invalid_identifier", "INVALID_COUNTER", text => text + `${field}=${"a".repeat(65)} 0\n`],
    ["arity", "INVALID_COUNTER", text => text + `${field}=extra_counter\n`],
    ["arity", "INVALID_COUNTER", text => text + `${field}=extra_counter 0 extra\n`],
    ["duplicate", "INVALID_COUNTER", text => text + `${field}=extra_counter 0\n${field}=extra_counter 0\n`],
    ["duplicate", "INVALID_COUNTER", text => text + `${field}=extra_counter 0\n${field}=extra_counter 1\n`],
    ["duplicate", "INVALID_COUNTER", text => text + `${field}=${requiredOf[field]} 0\n`],
    ["invalid_numeric", "INVALID_NUMERIC_MEASUREMENT", text => text + `${field}=extra_counter -1\n`],
    // The group stays present (one ignorable row) but lacks a mandatory key.
    ["required_missing", "COUNTERS_UNAVAILABLE", text => without(text, `${field}=${requiredOf[field]} `) + `${field}=extra_counter 0\n`],
    ["group_unavailable", "COUNTERS_UNAVAILABLE", text => without(text, `${field}=`)],
  ];
  const classification = (kind, field, subkind) => ({ source: kind, group: groupOf[field], subkind });
  for (const kind of ["job", "service"]) {
    for (const field of Object.keys(groupOf)) {
      for (const [subkind, code, mutate] of injections(field)) {
        assert.throws(() => parseCgroupObservation(mutate(raw(challenge, kind)), challenge, kind), error => {
          assert.equal(error.code, code, "Classification must not change the rejection code.");
          assert.deepEqual(error.diagnostic, classification(kind, field, subkind));
          return true;
        }, `${kind} ${field} ${subkind}`); cases++;
        // Through the real collector, in both phases, and into the private artifact.
        for (const phase of ["baseline", "final"]) {
          const run = setup({ [kind]: (value, state) => state.phase === phase ? mutate(value) : value });
          if (phase === "final") { assert.equal(run.resource.capture("baseline").passed, true); run.state.phase = "final"; }
          const result = run.resource.capture(phase);
          assert.equal(result.passed, false, `${kind} ${field} ${subkind} ${phase} must stay rejected`);
          assert.ok(result.evidence.errors.includes(code));
          assert.deepEqual(result.evidence.diagnostic, classification(kind, field, subkind));
          const saved = JSON.parse(readFileSync(run.resource.output, "utf8"));
          assert.deepEqual(saved[phase].diagnostic, classification(kind, field, subkind));
          assert.equal(saved[phase].phase, phase);
          assert.deepEqual(saved.binding, binding, "The classification stays attached to the run/job/source binding.");
          assert.equal(saved.passed, false); cases++;
        }
      }
    }
  }
  for (const [mutate, subkind] of [
    [text => text + "parent.pids.events=max 0\n", "duplicate"],
    [text => without(text, "parent.child.pids.events="), "group_unavailable"],
    [text => text + "parent.cgroup.stat=nr_extra -1\n", "invalid_numeric"],
  ]) {
    assert.throws(() => parseCgroupObservation(mutate(raw(challenge, "job")), challenge, "job"),
      error => error.diagnostic?.group === "service_pid_parent" && error.diagnostic.subkind === subkind && error.diagnostic.source === "job"); cases++;
  }
  // The explanation is closed-set only: hostile names, values, control bytes and size leave no trace.
  const hostile = [`${secret.toLowerCase()}`, "CORE\u0000 0", `a ${secret}`, `x ${"z".repeat(40)}`, `${"y".repeat(70000)} 0`];
  const traces = new RegExp(`${secret}|${secret.toLowerCase()}|CORE|yyyyy|zzzzz`);
  for (const row of hostile) {
    const text = raw(challenge, "service") + `cpu.stat=${row}\n`;
    let thrown;
    try { parseCgroupObservation(text, challenge); } catch (error) { thrown = error; }
    assert.ok(thrown, "Hostile counter rows must still be rejected.");
    assert.doesNotMatch(JSON.stringify({ code: thrown.code, diagnostic: thrown.diagnostic, message: thrown.message }), traces);
    const run = setup({ service: value => value + `cpu.stat=${row}\n` });
    const result = run.resource.capture("baseline");
    assert.equal(result.passed, false);
    const saved = readFileSync(run.resource.output, "utf8");
    assert.doesNotMatch(saved + counterDiagnosticLines(result.evidence).join("\n"), traces);
    cases++;
  }
  assert.equal(setup({ service: value => value + `cpu.stat=${"y".repeat(70000)} 0\n` }).resource.capture("baseline").evidence.diagnostic, undefined,
    "An oversized observation fails before any counter is classified; no dimension is guessed.");
  // A failure that is not a counter row carries no counter diagnostic at all.
  assert.equal(setup({ service: value => value.replace("memory.max=2147483648", "memory.max=garbage") }).resource.capture("baseline").evidence.diagnostic, undefined);
  assert.deepEqual(counterDiagnosticVocabulary, { source: ["job", "service"], group: ["cpu_stat", "memory_events", "pids_events", "service_pid_parent"],
    subkind: ["invalid_identifier", "arity", "duplicate", "invalid_numeric", "required_missing", "group_unavailable"] }); cases++;
  assert.deepEqual(counterDiagnosticLines({ phase: "final", diagnostic: { source: "service", group: "cpu_stat", subkind: "arity" },
    baselineDiagnostic: { source: "job", group: "memory_events", subkind: "duplicate" } }), [
    "DIAGNOSTIC: counter phase=final source=service group=cpu_stat subkind=arity",
    "DIAGNOSTIC: counter phase=baseline source=job group=memory_events subkind=duplicate"]);
  assert.deepEqual(counterDiagnosticLines({ phase: secret, diagnostic: { source: secret, group: { toString: () => secret }, subkind: ["arity"] } }),
    ["DIAGNOSTIC: counter phase=baseline source=unknown group=unknown subkind=unknown"], "Unknown values map to a documented enum without reflection.");
  assert.deepEqual(counterDiagnosticLines(undefined), []); assert.deepEqual(counterDiagnosticLines({ phase: "final" }), []); cases++;

  // Saved-baseline resume (the E2E producer): a rejected baseline cannot resume, and the final capture
  // rewrites the receipt, so its classification must be carried forward rather than lost.
  for (const kind of ["job", "service"]) {
    const rejectedBaseline = setup({ [kind]: (value, state) => state.phase === "baseline" ? value + "cpu.stat=extra_counter\n" : value });
    assert.equal(rejectedBaseline.resource.capture("baseline").passed, false);
    rejectedBaseline.state.phase = "final";
    const expectedBaseline = { source: kind, group: "cpu_stat", subkind: "arity" };
    const resumed = createOwnedResourceBounds({ ...rejectedBaseline.context, resume: true }, rejectedBaseline.effect);
    const finalResult = resumed.capture("final");
    assert.equal(finalResult.passed, false, "A rejected baseline stays a rejection after resume.");
    const saved = JSON.parse(readFileSync(resumed.output, "utf8"));
    assert.equal(saved.baseline, null);
    assert.deepEqual(saved.final.baselineDiagnostic, expectedBaseline);
    assert.equal(saved.final.diagnostic, undefined, "A healthy final collection must not invent a counter diagnostic.");
    assert.ok(saved.final.errors.includes("BASELINE_UNAVAILABLE"));
    assert.deepEqual(counterDiagnosticLines(finalResult.evidence), [`DIAGNOSTIC: counter phase=baseline source=${kind} group=cpu_stat subkind=arity`]);
    // Both phases rejecting (the shape of the hosted failure) keeps both explanations.
    const bothBad = setup({ [kind]: value => value + "memory.events=CORE 0\n" });
    assert.equal(bothBad.resource.capture("baseline").passed, false);
    bothBad.state.phase = "final";
    const bothResumed = createOwnedResourceBounds({ ...bothBad.context, resume: true }, bothBad.effect);
    const both = bothResumed.capture("final");
    assert.equal(both.passed, false);
    assert.deepEqual(both.evidence.diagnostic, { source: kind, group: "memory_events", subkind: "invalid_identifier" });
    assert.deepEqual(both.evidence.baselineDiagnostic, { source: kind, group: "memory_events", subkind: "invalid_identifier" }); cases++;
    // A saved classification is data, not trust: hostile or out-of-set values collapse to "unknown".
    for (const forged of [{ source: secret, group: "cpu_stat\n", subkind: { toString: () => secret }, extra: secret }, { source: "job" }]) {
      const tamperedDiagnostic = setup({ [kind]: (value, state) => state.phase === "baseline" ? value + "cpu.stat=extra_counter\n" : value });
      tamperedDiagnostic.resource.capture("baseline");
      const document = JSON.parse(readFileSync(tamperedDiagnostic.resource.output, "utf8"));
      document.baseline.diagnostic = forged;
      writeFileSync(tamperedDiagnostic.resource.output, JSON.stringify(document), { mode: 0o600 });
      tamperedDiagnostic.state.phase = "final";
      const reloaded = createOwnedResourceBounds({ ...tamperedDiagnostic.context, resume: true }, tamperedDiagnostic.effect);
      assert.equal(reloaded.capture("final").passed, false);
      const reloadedSaved = readFileSync(reloaded.output, "utf8");
      assert.equal(reloadedSaved.includes(secret), false, "A forged saved classification must not be reflected.");
      assert.deepEqual(JSON.parse(reloadedSaved).final.baselineDiagnostic, { source: forged.source === "job" ? "job" : "unknown", group: "unknown", subkind: "unknown" }); cases++;
    }
    // Not an object, another run's receipt, or a PASSED baseline carrying the field: nothing is retained.
    for (const [label, change] of [["string", document => { document.baseline.diagnostic = secret; }],
      ["other run", document => { document.binding.run = "atc-isolation-1234-fedcba654321"; }],
      ["passed baseline", document => { document.baseline.result.passed = true; document.baseline.diagnostic = { source: "job", group: "cpu_stat", subkind: "arity" }; }]]) {
      const forgedResume = setup({ [kind]: (value, state) => state.phase === "baseline" ? value + "cpu.stat=extra_counter\n" : value });
      forgedResume.resource.capture("baseline");
      const document = JSON.parse(readFileSync(forgedResume.resource.output, "utf8"));
      change(document);
      writeFileSync(forgedResume.resource.output, JSON.stringify(document), { mode: 0o600 });
      forgedResume.state.phase = "final";
      const reloaded = createOwnedResourceBounds({ ...forgedResume.context, resume: true }, forgedResume.effect);
      assert.equal(reloaded.capture("final").passed, false, label);
      assert.equal(JSON.parse(readFileSync(reloaded.output, "utf8")).final.baselineDiagnostic, undefined, `${label}: nothing may be retained`); cases++;
    }
    // A forged field on a baseline that really PASSED is outside the closed rehydration schema.
    const passed = setup();
    assert.equal(passed.resource.capture("baseline").passed, true);
    const passedDocument = JSON.parse(readFileSync(passed.resource.output, "utf8"));
    passedDocument.baseline.diagnostic = { source: kind, group: "cpu_stat", subkind: "arity" };
    writeFileSync(passed.resource.output, JSON.stringify(passedDocument), { mode: 0o600 });
    passed.state.phase = "final";
    const refused = createOwnedResourceBounds({ ...passed.context, resume: true }, passed.effect);
    assert.equal(refused.capture("final").passed, false);
    assert.ok(refused.evidence.final.errors.includes("UNRECOGNIZED_BASELINE_FIELD")); cases++;
  }

  for (const [from, to] of [
    ["memory.max=2147483648", "memory.max=max"], ["memory.max=2147483648", "memory.max=2147483649"],
    ["memory.max=2147483648", "memory.max=0"], ["memory.max=2147483648", "memory.max=garbage"],
    ["memory.max=2147483648\n", ""], ["memory.max=2147483648", "memory.max=unavailable"],
    ["cpu.max=100000 100000", "cpu.max=max 100000"], ["cpu.max=100000 100000", "cpu.max=100001 100000"],
    ["cpu.max=100000 100000", "cpu.max=100000 0"], ["cpu.max=100000 100000", "cpu.max=1"],
    ["pids.max=max", "pids.max=513"], ["pids.max=max", "pids.max=-1"], ["pids.max=max", "pids.max=0"],
    ["memory.events=oom 0", "memory.events=oom 1"], ["memory.events=oom_kill 0", "memory.events=oom_kill 1"],
    ["memory.events=oom_kill 0\n", ""], ["pids.events=max 0", "pids.events=max 1"], ["pids.events=max 0", "pids.events=unavailable"],
    ["selfMembership=0::/", "selfMembership=0::/foreign"], ["initMembership=0::/", "initMembership=0::/foreign"],
    [" / /sys/fs/cgroup ", " /foreign /sys/fs/cgroup "], [" - cgroup2 ", " - cgroup "],
    ["inode=200", "inode=0"], ["memory.swap.max=0", "memory.swap.max=unavailable"], ["SwapTotal:=0", "SwapTotal:=unknown"],
  ]) rejection({ service: value => value.replace(from, to) });
  rejection({ service: value => value.replace(/^challenge=.*$/m, "challenge=" + "f".repeat(64)) });
  rejection({ service: value => value.replace("hostname=" + id.slice(0, 12), "hostname=ffffffffffff") });
  rejection({ service: () => { throw new Error(secret); } });
  rejection({ service: () => secret.repeat(10000) });
  rejection({ foreign: true });
  for (const mutation of [
    value => { value.CgroupDriver = "systemd"; }, value => { value.SecurityOptions = []; },
    value => { value.Architecture = "unknown"; }, value => { delete value.MemoryLimit; },
  ]) rejection({ info: mutation });
  for (const mutation of [
    item => { item.Config.Labels["atc.owned-isolation"] = "another-run"; },
    item => { item.Config.Image = images.auth; }, item => { item.Id = "bad-id"; },
    item => { item.HostConfig.CgroupParent = "/foreign"; }, item => { item.HostConfig.CgroupnsMode = "host"; },
    item => { item.HostConfig.PidMode = "host"; }, item => { item.HostConfig.Privileged = true; },
    item => { item.HostConfig.SecurityOpt = ["seccomp=unconfined"]; },
    item => { item.HostConfig.CapAdd = ["SYS_ADMIN"]; }, item => { item.HostConfig.Binds = ["/:/host"]; },
    item => { item.HostConfig.Memory = 0; }, item => { item.HostConfig.MemorySwap = -1; },
    item => { item.State.OOMKilled = true; }, item => { item.State.Running = false; }, item => { delete item.State.OOMKilled; },
  ]) rejection({ inspect: items => mutation(items[0]) });
  for (const [mutation, expected] of [
    [item => { item.HostConfig.PidsLimit = null; }, "CHILD_REQUEST_CHANGED"],
    [item => { delete item.HostConfig.PidsLimit; }, "CHILD_REQUEST_CHANGED"],
    [item => { item.HostConfig.PidsLimit = 64; }, "CHILD_REQUEST_CHANGED"],
    [item => { item.HostConfig.PidsLimit = 127; }, "CHILD_REQUEST_CHANGED"],
    [item => { item.HostConfig.PidsLimit = 129; }, "CHILD_REQUEST_CHANGED"],
    [item => { item.HostConfig.PidsLimit = -1; }, "CHILD_REQUEST_CHANGED"],
    [item => { item.HostConfig.PidsLimit = 0; }, "CHILD_REQUEST_CHANGED"],
    [item => { item.HostConfig.PidsLimit = 128.5; }, "INVALID_CHILD_REQUEST"],
  ]) rejection({ inspect: items => mutation(items[0]) }, "baseline", expected);
  for (const [from, to] of [
    ["memory.max=3221225472", "memory.max=3221225473"], ["cpu.max=300000 100000", "cpu.max=300001 100000"],
    ["memory.events=oom 0", "memory.events=oom 1"], ["inode=100", "inode=200"],
  ]) rejection({ job: value => value.replace(from, to) });

  for (const [from, to] of [
    ["inode=200", "inode=201"], ["device=30", "device=31"],
    ["memory.events=oom_kill 0", "memory.events=unavailable"], ["memory.max=2147483648", "memory.max=1073741824"],
    ["cpu.stat=usage_usec 10", "cpu.stat=usage_usec 0"], ["memory.swap.max=0", "memory.swap.max=max"],
  ]) rejection({ service: (value, state) => state.phase === "final" ? value.replace(from, to) : value }, "final");
  rejection({ info: (value, state) => { if (state.phase === "final") value.ID = "ffffffff-ffff-ffff-ffff-ffffffffffff"; } }, "final");
  rejection({ inspect: (items, state) => { if (state.phase === "final") items[0].State.StartedAt = "2026-10-11T16:01:00.000000000Z"; } }, "final");
  rejection({ service: (value, state) => { if (state.phase === "final") throw new Error(secret); return value; } }, "final");

  const pressure = setup({ service: (value, state) => state.phase === "final"
    ? value.replace("memory.events=high 0", "memory.events=high 7")
      .replace("cpu.stat=nr_throttled 0", "cpu.stat=nr_throttled 3").replace("cpu.stat=throttled_usec 0", "cpu.stat=throttled_usec 9") : value });
  assert.equal(pressure.resource.capture("baseline").passed, true);
  pressure.state.phase = "final";
  assert.equal(pressure.resource.capture("final").passed, true, "Pressure and throttling are observations, not OOM events.");
  const noBoot = setup({ service: value => value.replace("bootId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "bootId=unavailable") });
  assert.equal(noBoot.resource.capture("baseline").passed, true);
  noBoot.state.phase = "final";
  assert.equal(noBoot.resource.capture("final").passed, true);
  assert.equal(noBoot.resource.evidence.final.service.identity.bootIdStatus, "unavailable");
  const ratio = setup({ service: value => value.replace("cpu.max=100000 100000", "cpu.max=50000 100000") });
  assert.equal(ratio.resource.capture("baseline").passed, true);
  const optional = setup({ service: value => value.replace("memory.peak=65536", "memory.peak=unavailable").replace("pids.peak=25", "pids.peak=unavailable") });
  assert.equal(optional.resource.capture("baseline").passed, true);
  assert.equal(optional.resource.evidence.baseline.service.usage.pidsPeak.status, "unavailable");
  assert.throws(() => createOwnedResourceBounds({ ...test.context, jobId: "1235" }, test.effect)); cases++;
  assert.throws(() => parseCgroupObservation(raw("a".repeat(64)) + "environment=" + secret, "a".repeat(64))); cases++;
  const swapped = structuredClone(test.resource.evidence.final);
  swapped.daemon.childEnforcement = true;
  assert.equal(evaluateOwnedResourceBounds(swapped, test.resource.evidence.baseline).passed, false); cases++;
  const wrongBinding = structuredClone(test.resource.evidence.final);
  wrongBinding.binding.commit = "d".repeat(40);
  assert.equal(evaluateOwnedResourceBounds(wrongBinding, test.resource.evidence.baseline).passed, false); cases++;

  const noBaseline = setup();
  assert.equal(noBaseline.resource.capture("final").passed, false);
  assert.ok(noBaseline.resource.evidence.final.job, "Failure diagnostics still collect the current job");
  cases++;
  const tampered = setup();
  assert.equal(tampered.resource.capture("baseline").passed, true);
  const tamperedEvidence = JSON.parse(readFileSync(tampered.resource.output, "utf8"));
  tamperedEvidence.baseline.service.environment = secret;
  writeFileSync(tampered.resource.output, JSON.stringify(tamperedEvidence), { mode: 0o600 });
  let tamperedResume;
  assert.doesNotThrow(() => { tamperedResume = createOwnedResourceBounds({ ...tampered.context, resume: true }, tampered.effect); }, "A rejected baseline must not stop final diagnostics");
  assert.equal(tamperedResume.capture("final").passed, false);
  assert.ok(tamperedResume.evidence.final.errors.includes("UNRECOGNIZED_BASELINE_FIELD"));
  assert.equal(readFileSync(tamperedResume.output, "utf8").includes(secret), false);
  cases++;
  const missingCounter = setup();
  assert.equal(missingCounter.resource.capture("baseline").passed, true);
  const missingCounterEvidence = JSON.parse(readFileSync(missingCounter.resource.output, "utf8"));
  delete missingCounterEvidence.baseline.service.memoryEvents.max;
  writeFileSync(missingCounter.resource.output, JSON.stringify(missingCounterEvidence), { mode: 0o600 });
  const missingCounterResume = createOwnedResourceBounds({ ...missingCounter.context, resume: true }, missingCounter.effect);
  assert.equal(missingCounterResume.capture("final").passed, false, "A resumed baseline without memory.events max must fail closed.");
  assert.ok(missingCounterResume.evidence.final.errors.includes("BASELINE_UNAVAILABLE")); cases++;
  for (const preparation of ["missing", "rejected", "malformed"]) {
    const early = setup();
    if (preparation === "rejected") {
      early.state.items[0].State.OOMKilled = true;
      assert.equal(early.resource.capture("baseline").passed, false);
    } else if (preparation === "malformed") {
      early.resource.capture("baseline");
      writeFileSync(early.resource.output, "{" + secret);
    }
    const end = createOwnedResourceBounds({ ...early.context, resume: true }, early.effect);
    assert.equal(end.capture("final").passed, false, `The ${preparation} baseline must reject acceptance`);
    const saved = JSON.parse(readFileSync(end.output, "utf8"));
    assert.equal(saved.passed, false);
    assert.equal(saved.final.result.passed, false);
    assert.ok(saved.final.errors.includes("BASELINE_UNAVAILABLE"));
    assert.ok(saved.final.job, "Early-final failure must retain freshly collected job evidence");
    assert.equal(JSON.stringify(saved).includes(secret), false);
    cases++;
  }

  // Enumerate every saved leaf and collection boundary. A recognized key does
  // not make its value publishable, even when the resource outcome is rejected.
  const closed = setup({ all: true });
  assert.equal(closed.resource.capture("baseline").passed, true);
  const original = JSON.parse(readFileSync(closed.resource.output, "utf8"));
  const paths = [];
  function visit(value, trail = []) {
    if (Array.isArray(value)) paths.push(trail);
    if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) visit(child, [...trail, key]);
    } else paths.push(trail);
  }
  visit(original.baseline);
  const sentinel = "INDEPENDENT_PRIVATE_SENTINEL\npostgres://example.invalid/not-a-key";
  function corrupt(trail, replacement, remove = false) {
    const record = structuredClone(original);
    let target = record.baseline;
    for (const key of trail.slice(0, -1)) target = target[key];
    if (remove) delete target[trail.at(-1)];
    else target[trail.at(-1)] = replacement;
    writeFileSync(closed.resource.output, JSON.stringify(record), { mode: 0o600 });
    const resource = createOwnedResourceBounds({ ...closed.context, resume: true }, closed.effect);
    assert.equal(resource.capture("final").passed, false, `Invalid saved domain must fail: ${trail.join(".")}`);
    assert.equal(resource.evidence.baseline, null, `Invalid saved metadata cannot be retained: ${trail.join(".")}`);
    const saved = readFileSync(resource.output, "utf8");
    assert.equal(saved.includes("INDEPENDENT_PRIVATE_SENTINEL"), false, `Invalid field leaked: ${trail.join(".")}`);
    assert.ok(resource.evidence.final.job, "Rejected baselines still retain fresh final measurements");
    cases++;
  }
  for (const trail of paths) {
    corrupt(trail, sentinel);
    corrupt(trail, { secret: sentinel });
    let originalValue = original.baseline;
    for (const key of trail) originalValue = originalValue[key];
    if (typeof originalValue === "string") corrupt(trail, originalValue + "\n");
    if (!(trail.at(-2) === "memoryEvents" && ["low", "high", "max", "oom_group_kill"].includes(trail.at(-1)))) corrupt(trail, undefined, true);
  }
  for (const [trail, value] of [
    [["job", "limits", "cpu", "ratio"], 0.5],
    [["job", "usage", "memoryCurrentBytes"], "32768"],
    [["job", "identity", "device"], -1],
    [["service", "limits", "swap", "value"], Number.MAX_SAFE_INTEGER + 1],
    [["daemon", "securityOptions"], ["rootless", "rootless"]],
    [["daemon", "controllerSupport", "MemoryLimit"], 0],
    [["containers", "0", "state", "exitCode"], -1],
    [["containers", "0", "state", "exitCode"], 256],
    [["containers", "0", "state", "restartCount"], -1],
    [["containers", "0", "state", "startedAt"], "2026-02-30T16:00:00Z"],
    [["observedAt"], "2026-02-30T16:00:00.000Z"],
  ]) corrupt(trail, value);
  for (const options of [{ all: true },
    { service: value => value.replace("bootId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "bootId=unavailable") },
    { service: value => value.replace("memory.peak=65536", "memory.peak=unavailable").replace("pids.peak=25", "pids.peak=unavailable") },
  ]) {
    const valid = setup(options);
    assert.equal(valid.resource.capture("baseline").passed, true);
    const restored = createOwnedResourceBounds({ ...valid.context, resume: true }, valid.effect);
    assert.equal(restored.capture("final").passed, true, "Valid saved domain variants must remain acceptable");
  }

  const e2eRun = "atc-e2e-1234-abcdef123456";
  const immutableImage = "pgvector/pgvector@sha256:" + "8".repeat(64);
  // Docker inspect encodes an unset *int64 PidsLimit as JSON null. Preserve that
  // canonical receipt value for both that API shape and a defensive absent field.
  for (const absentPids of ["null", "absent"]) {
    const untagged = setup({ inspect: items => {
      if (absentPids === "null") items[0].HostConfig.PidsLimit = null;
      else delete items[0].HostConfig.PidsLimit;
    } });
    untagged.state.items[0].Name = "/" + e2eRun;
    untagged.state.items[0].Config.Image = immutableImage;
    untagged.state.items[0].Config.Labels["atc.owned-isolation"] = e2eRun;
    const e2e = createOwnedResourceBounds({ ...untagged.context, run: e2eRun, witnessImage: immutableImage }, untagged.effect);
    assert.equal(e2e.capture("baseline").passed, true, "An immutable image digest does not require a tag");
    assert.equal(JSON.parse(readFileSync(e2e.output, "utf8")).baseline.containers[0].requestedChildLimits.pids, null);
    untagged.state.phase = "final";
    const resumedE2e = createOwnedResourceBounds({ ...untagged.context, run: e2eRun, witnessImage: immutableImage, resume: true }, untagged.effect);
    assert.equal(resumedE2e.capture("final").passed, true);
    const receipt = JSON.parse(readFileSync(resumedE2e.output, "utf8"));
    assert.equal(receipt.baseline.containers[0].requestedChildLimits.pids, null);
    assert.equal(receipt.final.containers[0].requestedChildLimits.pids, null);
    assert.equal(resumedE2e.evidence.passed, true);
    cases++;
  }

  const resume = setup();
  assert.equal(resume.resource.capture("baseline").passed, true);
  resume.state.phase = "final";
  const resumed = createOwnedResourceBounds({ ...resume.context, resume: true }, resume.effect);
  assert.equal(resumed.capture("final").passed, true);
  assert.equal(resumed.evidence.passed, true);

  const alias = path.join(fixture, "resource-command-alias.mjs");
  symlinkSync(modulePath, alias);
  for (const entry of [modulePath, alias]) {
    const rejected = spawnSync(process.execPath, [entry, "invalid-mode"], {
      encoding: "utf8", timeout: 5000, maxBuffer: 65536,
      env: { PATH: process.env.PATH },
    });
    assert.equal(rejected.error, undefined);
    assert.equal(rejected.status, 1, "Both direct and symlink CLI paths must execute argument validation");
    assert.match(rejected.stderr, /ERROR: owned resource evidence rejected \(INVALID_RESOURCE_COMMAND\)/);
    cases++;
  }

  const aliasDirectory = path.join(fixture, "path aliases # %");
  symlinkSync(path.dirname(modulePath), aliasDirectory, "dir");
  const fileDirectory = path.join(fixture, "file aliases # %"), supportedFileAlias = path.join(fileDirectory, "resource.mjs");
  mkdirSync(fileDirectory); symlinkSync(modulePath, supportedFileAlias);
  for (const name of ["owned-isolation-config.mjs", "owned-isolation-provenance.mjs"])
    symlinkSync(path.join(import.meta.dirname, name), path.join(fileDirectory, name));
  const bin = path.join(fixture, "bin"), rootProbe = path.join(fixture, "root-probe.json");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "bash"), `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ROOT_PROBE, JSON.stringify({ cwd: process.cwd(), script: process.argv[2] })); process.exit(73);\n`, { mode: 0o755 });
  for (const mode of [
    { flags: [], env: {} },
    { flags: ["--preserve-symlinks-main"], env: {} },
    { flags: [], env: { NODE_OPTIONS: "--preserve-symlinks-main" } },
    { flags: ["--preserve-symlinks-main", "--preserve-symlinks"], env: {} },
    { flags: [], env: { NODE_OPTIONS: "--preserve-symlinks-main --preserve-symlinks" } },
  ]) for (const entry of [realpathSync(modulePath), path.join(aliasDirectory, path.basename(modulePath)), supportedFileAlias, alias]) {
    for (const operation of ["invalid", "root", "import"]) {
      rmSync(rootProbe, { force: true });
      const command = operation === "import" ? ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(entry).href)});`]
        : [entry, ...(operation === "root" ? ["e2e", "baseline"] : ["invalid-mode"])];
      const result = spawnSync(process.execPath, [...mode.flags, ...command], {
        encoding: "utf8", timeout: 5000, maxBuffer: 65536, env: { PATH: bin, ROOT_PROBE: rootProbe, ...mode.env },
      });
      const preserved = mode.flags.includes("--preserve-symlinks-main") || Boolean(mode.env.NODE_OPTIONS);
      const preservedImport = mode.flags.includes("--preserve-symlinks") || mode.env.NODE_OPTIONS?.split(/\s+/).includes("--preserve-symlinks");
      const unresolved = !process.env.ATC_RESOURCE_PROOF_MODULE && entry === alias && (operation === "import" ? preservedImport : preserved);
      assert.equal(result.error, undefined); assert.equal(result.stdout, "");
      assert.equal(result.status, operation === "import" && !unresolved ? 0 : 1, "Every resource CLI identity mode must execute or fail closed; imports must stay inert.");
      if (unresolved) assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/, "External preserved file aliases without adjacent dependencies are explicitly unsupported.");
      else if (operation === "import") assert.equal(result.stderr, "");
      else assert.match(result.stderr, new RegExp(`ERROR: owned resource evidence rejected \\(${operation === "root" ? "OBSERVATION_UNAVAILABLE" : "INVALID_RESOURCE_COMMAND"}\\)`));
      if (operation === "root" && !unresolved) {
        const canonicalRoot = path.resolve(path.dirname(realpathSync(modulePath)), "../..");
        assert.deepEqual(JSON.parse(readFileSync(rootProbe, "utf8")), { cwd: canonicalRoot, script: path.join(canonicalRoot, "ci/gitlab/assert-git-metadata.sh") }, "Resource provenance must use the canonical checkout root.");
      } else assert.ok(!existsSync(rootProbe), "Imports and invalid modes must not run source or service commands.");
      assert.equal(result.stderr.includes(secret), false); cases++;
    }
  }

  const isolationSource = readFileSync(process.env.ATC_OWNED_ISOLATION_SOURCE ?? path.join(import.meta.dirname, "owned-isolation.mjs"), "utf8");
  const launch = '"--cpus", "1", "--pids-limit", "128", "--security-opt", "no-new-privileges:true",';
  assert.ok(isolationSource.includes(launch), "Every ordinary owned service must request the exact 128-PID child limit.");
  // The E2E CLI must surface the classification of a rejected capture (#564). Its capture path needs a
  // live Docker daemon and cgroup, so this pins the production call site; the database consumer is
  // exercised for real in test-runtime-evidence.mjs.
  assert.ok(readFileSync(modulePath, "utf8").includes("for (const line of counterDiagnosticLines(result.evidence)) console.error(line);"),
    "The E2E resource CLI must print the counter classification of a rejected capture.");
  if (!process.env.ATC_RESOURCE_PROOF_MODULE) {
    const source = readFileSync(modulePath, "utf8");
    const reversions = [
      ["use-human-root-filesystem-name", "stat -f -c '%t' /sys/fs/cgroup", "stat -f -c '%T' /sys/fs/cgroup"],
      ["use-human-parent-filesystem-name", "stat -f -c '%t' \"$parent\"", "stat -f -c '%T' \"$parent\""],
      ["use-human-child-filesystem-name", "stat -f -c '%t' \"$child\"", "stat -f -c '%T' \"$child\""],
      ["ignore-root-filesystem-magic", 'requireValue(one("filesystemMagic") === cgroup2Magic, "UNSUPPORTED_CGROUP_FILESYSTEM");', 'requireValue(true, "UNSUPPORTED_CGROUP_FILESYSTEM");'],
      ["ignore-parent-filesystem-magic", 'requireValue(one(`${prefix}filesystemMagic`) === cgroup2Magic, "UNSUPPORTED_PARENT_FILESYSTEM");', 'requireValue(true, "UNSUPPORTED_PARENT_FILESYSTEM");'],
      ["ignore-live-pid-peak-reset", 'check(previousPeak?.status !== "observed" || (sample?.usage?.pidsPeak?.status === "observed"\n        && sample.usage.pidsPeak.value >= previousPeak.value), `${kind.toUpperCase()}_PID_PEAK_CHANGED`);', 'check(true, `${kind.toUpperCase()}_PID_PEAK_CHANGED`);'],
      ["reject-proven-inherited-max", 'inheritedPids && (sample?.limits?.pids?.status === "unbounded"\n      || (sample?.limits?.pids?.status === "observed" && Number.isSafeInteger(sample.limits.pids.value)\n      && sample.limits.pids.value > 0 && sample.limits.pids.value <= policy.pids))', 'sample?.limits?.pids?.status === "observed" && Number.isSafeInteger(sample.limits.pids.value) && sample.limits.pids.value > 0 && sample.limits.pids.value <= policy.pids'],
      ["skip-actual-ancestor-read", 'for name in pids.max pids.current pids.peak pids.events cgroup.events cgroup.stat; do', 'for name in pids.current pids.peak pids.events cgroup.events cgroup.stat; do'],
      ["accept-symlink-parent", '[ -d /run ] && [ ! -L /run ] && [ -d "$parent" ] && [ ! -L "$parent" ]', '[ -d /run ] && [ -d "$parent" ]'],
      ["skip-object-ancestry", 'child?.device === service?.identity?.device && child?.inode === service?.identity?.inode', 'true'],
      ["skip-mount-authentication", 'requireValue(options.length === new Set(options).size', 'requireValue(true || options.length === new Set(options).size'],
      ["ignore-parent-and-child-denials", 'parent?.events?.max === 0 && child?.events?.max === 0', 'true'],
      ["ignore-service-denials", 'check(sample?.pidsEvents?.max === 0,', 'check(kind === "service" || sample?.pidsEvents?.max === 0,'],
      ["accept-missing-memory-max-counter", 'check(Number.isSafeInteger(sample?.memoryEvents?.max) && sample.memoryEvents.max >= 0,\n      `${kind.toUpperCase()}_MEMORY_MAX_COUNTER_UNAVAILABLE`);', 'check(true, `${kind.toUpperCase()}_MEMORY_MAX_COUNTER_UNAVAILABLE`);'],
      ["ignore-extra-descendants", 'parent?.cgroupStat?.nr_descendants === 1', 'true'],
      ["skip-ancestor-continuity", 'requireProof(["device", "inode", "filesystem", "mount"].every(key => same(parent?.[key], previous?.[key]))\n      && ["name", "device", "inode", "filesystem"].every(key => same(child?.[key], previous?.descendant?.[key])), "SERVICE_PID_ANCESTOR_CHANGED");', 'requireProof(true, "SERVICE_PID_ANCESTOR_CHANGED");'],
      ["reuse-ancestor-baseline-at-completion", 'snapshot.job = parseCgroupObservation(io.local(jobChallenge), jobChallenge, "job");', 'snapshot.job = phase === "final" ? evidence.baseline.job : parseCgroupObservation(io.local(jobChallenge), jobChallenge, "job");'],
      ["drop-diagnostic-propagation", '      if (diagnostic) snapshot.diagnostic = diagnostic;\n', ''],
      ["drop-baseline-diagnostic-retention", '      if (baselineDiagnostic) snapshot.baselineDiagnostic = baselineDiagnostic;\n', ''],
      ["drop-cli-counter-diagnostic", '      for (const line of counterDiagnosticLines(result.evidence)) console.error(line);\n', ''],
      ["merge-arity-into-identifier-diagnostic", 'diagnose("arity")', 'diagnose("invalid_identifier")'],
      ["lose-numeric-diagnostic", 'numeric(pair[1], false, diagnose("invalid_numeric"))', 'numeric(pair[1])'],
      ["reflect-unknown-diagnostic-input", 'allowed.includes(candidate) ? candidate : "unknown"', 'candidate'],
      ["reject-live-kernel-counter", '/^[a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*)*$/', '/^[a-z_]+$/'],
      ["ignore-duplicate-unretained-counter", '!seen.has(pair[0])', '!Object.hasOwn(result, pair[0])'],
      ["skip-symlink-cli", 'pathToFileURL(realpathSync(process.argv[1])).href', 'pathToFileURL(path.resolve(process.argv[1])).href'],
      ["skip-preserved-symlink-cli", 'moduleUrl.href ===', 'import.meta.url ==='],
      ["alias-relative-checkout-root", 'path.dirname(fileURLToPath(moduleUrl))', 'import.meta.dirname'],
      ["execute-on-import", 'if (process.argv[1] &&', 'if (true || process.argv[1] &&'],
      ["retain-unvalidated-saved-values", 'assertClosedBaseline(previous.baseline, context);', '/* Reverted saved-domain boundary. */'],
      ["throw-before-final-diagnostics", 'catch (error) { baselineReadError = safeError(error); }', 'catch (error) { throw error; }'],
      ["require-tagged-witness", '/(?:supabase\\/postgres|pgvector\\/pgvector)(?::[^@]+)?@sha256:[0-9a-f]{64}$/', '/(?:supabase\\/postgres|pgvector\\/pgvector):/'],
      ["remove-parent-gate", 'snapshot.result = evaluateOwnedResourceBounds(snapshot, phase === "final" ? evidence.baseline : null);', 'snapshot.result = { passed: true, status: "observed-contained", errors: [], childEnforcement: false };'],
      ["mislabel-child-enforcement", 'childEnforcement: false,\n    nameIsHostInspectedOuterId', 'childEnforcement: true,\n    nameIsHostInspectedOuterId'],
      ["reuse-baseline-at-completion", 'snapshot.service = parseCgroupObservation(docker(["exec", witness.id, "sh", "-c", cgroupProbeScript, "--", serviceChallenge]), serviceChallenge);', 'snapshot.service = phase === "final" ? evidence.baseline.service : parseCgroupObservation(docker(["exec", witness.id, "sh", "-c", cgroupProbeScript, "--", serviceChallenge]), serviceChallenge);'],
      ["coerce-null-pids-to-zero", "pids: host.PidsLimit ?? null", "pids: host.PidsLimit ?? 0"],
      ["remove-ordinary-exact-pids-guard", '&& requested.nanoCpus === 1e9 && requested.pids === 128, "CHILD_REQUEST_CHANGED");', '&& requested.nanoCpus === 1e9, "CHILD_REQUEST_CHANGED");'],
    ];
    reversionCount = reversions.length;
    for (const [name, old, replacement] of reversions) {
      assert.ok(source.includes(old), `Reversion must change production behavior: ${name}`);
      const filename = path.join(fixture, name + ".mjs");
      const changed = source.replace(old, replacement).replaceAll('"./owned-isolation-provenance.mjs"', JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "owned-isolation-provenance.mjs")).href))
        .replaceAll('"./owned-isolation-config.mjs"', JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "owned-isolation-config.mjs")).href));
      writeFileSync(filename, changed);
      const result = spawnSync(process.execPath, [path.join(import.meta.dirname, "test-owned-resource-bounds.mjs")], {
        encoding: "utf8", timeout: 30000, maxBuffer: 1048576,
        env: { ...process.env, ATC_RESOURCE_PROOF_MODULE: filename },
      });
      assert.notEqual(result.status, 0, `Unchanged controls must fail against ${name}`);
      assert.equal(result.error, undefined, `Reversion must fail a check, not its harness: ${name}`);
      assert.match(result.stderr, /AssertionError/);
    }
    const launchMutant = path.join(fixture, "remove-ordinary-pids-launch.mjs");
    writeFileSync(launchMutant, isolationSource.replace(launch, '"--cpus", "1", "--security-opt", "no-new-privileges:true",'));
    const launchResult = spawnSync(process.execPath, [path.join(import.meta.dirname, "test-owned-resource-bounds.mjs")], {
      encoding: "utf8", timeout: 30000, maxBuffer: 1048576,
      env: { ...process.env, ATC_RESOURCE_PROOF_MODULE: modulePath, ATC_OWNED_ISOLATION_SOURCE: launchMutant },
    });
    assert.notEqual(launchResult.status, 0, "Removing the ordinary launch PID flag must fail a production-source control.");
    assert.equal(launchResult.error, undefined, "The launch-flag control must fail an assertion, not its harness.");
    assert.match(launchResult.stderr, /AssertionError/);
  }
  console.log(`OK: measured shared-parent collection; ${cases} controls and ${reversionCount} production reversions.`);
} finally { rmSync(fixture, { recursive: true, force: true }); }
