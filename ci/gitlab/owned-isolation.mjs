import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { bindingKeys, hostedRunner, images, inngestSinkPort, makeEnvironment } from "./owned-isolation-config.mjs";
import { checkedSource, verifyOwnedHealth } from "./owned-isolation-provenance.mjs";
import { startEventSink, startGateway } from "./owned-isolation-gateway.mjs";
import { createOwnedFinalizer } from "./owned-isolation-lifecycle.mjs";
import { atomicEvidence, createRuntimeEvidence, observeOwnedContainers } from "./runtime-evidence.mjs";
import { initializeIsolationChecks } from "./isolation-checks.mjs";
import { counterDiagnosticLines, createOwnedResourceBounds } from "./owned-resource-bounds.mjs";

const root = path.resolve(path.dirname(realpathSync(fileURLToPath(import.meta.url))), "../..");
const evidence = createRuntimeEvidence(root, "owned-isolation");
evidence.begin("preflight");
const resources = { containers: [], children: [], servers: [], network: false, volume: false };
let stage = "preflight";
let temporary;
let log;
let run;
let resourceBounds;
const hosted = hostedRunner(process.env);
const state = { successful: false, stopping: false };
const receiptOutput = path.join(root, "ci-receipts/database.sha");
const status = { schema: 1, passed: false, stages: [], cleanup: false, images,
  resourceContainment: hosted ? "not-measured-github-hosted" : "measured",
  declaredResourceCaps: { jobMiB: 3072, jobCpu: 3, serviceMiB: 2048, serviceCpu: 1,
    postgresMiB: 768, authMiB: 128, storageMiB: 384, restEachMiB: 128, redisMiB: 64, appHeapEachMiB: 1024 } };

function command(executable, args, options = {}) {
  const { substage = "preflight", diagnostic = false, ...execution } = options;
  if (!diagnostic) evidence.begin(stage, substage);
  try {
    const result = execFileSync(executable, args, { cwd: root, encoding: "utf8", timeout: 180_000,
      stdio: ["pipe", "pipe", log ?? "pipe"], maxBuffer: 1024 * 1024, ...execution });
    if (!diagnostic) evidence.end();
    return result;
  } catch (error) {
    if (!diagnostic) error.runtimeDiagnostic = evidence.end(error);
    throw error;
  }
}
function dockerEnv() {
  return { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG,
    DOCKER_HOST: "tcp://docker:2375", DOCKER_TLS_CERTDIR: "", DOCKER_CONFIG: path.join(temporary, "docker-client") };
}
function docker(args, options) {
  let substage = { info: "docker-info", pull: "image-pull" }[args[0]];
  if (["stop", "start"].includes(args[0])) substage = `${args.at(-1).endsWith("-storage") ? "storage" : "auth"}-${args[0]}`;
  if (["network", "volume"].includes(args[0]) && args[1] === "create") substage = `${args[0]}-create`;
  if (args[0] === "exec") substage = args.includes("pg_isready") ? "postgres-readiness" : stage === "managed-postgres" ? "postgres-role-passwords" : "database-clone";
  return command("docker", ["--config", path.join(temporary, "docker-client"), "--host", "tcp://docker:2375", ...args], { substage, ...options, env: dockerEnv() });
}
function privateEnv(name, entries) {
  const filename = path.join(temporary, `${name}.env`);
  if (Object.values(entries).some(value => /[\r\n]/.test(value))) throw new Error("Invalid service environment.");
  writeFileSync(filename, Object.entries(entries).map(([key, value]) => `${key}=${value}\n`).join(""), { mode: 0o600, flag: "wx" });
  return filename;
}
function service(name, image, memory, env, args = [], extra = []) {
  const fullName = `${run}-${name}`;
  // Register before creation so a client timeout still cleans the exact attempted name.
  resources.containers.push(fullName);
  docker(["run", "--detach", "--name", fullName, "--label", `atc.owned-isolation=${run}`,
    "--network", run, "--network-alias", name, "--memory", `${memory}m`, "--memory-swap", `${memory}m`,
    "--cpus", "1", "--pids-limit", "128", "--security-opt", "no-new-privileges:true",
    "--env-file", privateEnv(name, env), ...extra, image, ...args], { substage: `${name === "db" ? "postgres" : name}-create` });
  return fullName;
}
async function ready(label, condition, seconds = 90) {
  const began = Date.now();
  const substage = { "managed-postgres": "postgres-readiness", gotrue: "auth-readiness", "main-provenance": "main-app-readiness", rag: "rag-app-readiness" }[label] ?? `${label}-readiness`;
  let lastError;
  for (let i = 0; i < seconds; i++) {
    evidence.begin(stage, substage);
    const exited = resources.children.find(child => child.spawnError || child.exitCode != null || child.signalCode != null);
    if (exited) {
      const error = exited.spawnError ?? Object.assign(new Error("An owned app exited."), { code: "UNEXPECTED_EXIT", exitCode: exited.exitCode, signal: exited.signalCode });
      error.runtimeDiagnostic ??= evidence.end(error);
      throw error;
    }
    let succeeded = false;
    try { succeeded = await condition(); }
    catch (error) { lastError = error; }
    if (succeeded) {
      evidence.end().elapsedMs = Date.now() - began;
      if (label === "managed-postgres") captureResources("baseline");
      return;
    }
    await delay(1000);
  }
  evidence.begin(stage, substage);
  const error = Object.assign(new Error("Owned service readiness failed."), { code: "ETIMEDOUT", status: lastError?.status, signal: lastError?.signal });
  error.runtimeDiagnostic = evidence.end(error);
  error.runtimeDiagnostic.elapsedMs = Date.now() - began;
  throw error;
}
async function httpOk(url) {
  return (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok;
}
function captureResources(phase) {
  if (hosted) return;
  evidence.begin(stage, `resource-${phase}`);
  try {
    const result = resourceBounds?.capture(phase);
    if (!result?.passed) {
      for (const line of counterDiagnosticLines(result?.evidence)) console.error(line);
      throw Object.assign(new Error("Actual resource containment unavailable."), { code: "RESOURCE_BOUNDS" });
    }
    evidence.end();
  } catch (error) {
    error.runtimeDiagnostic = evidence.end(error);
    evidence.data.failure ??= error.runtimeDiagnostic;
    throw error;
  }
}
function startApp(app, port, env) {
  evidence.begin(stage, `${app}-app-spawn`);
  const appEnv = { ...env };
  // The actual Git checkout supplies provenance; the expected event SHA stays with the verifier.
  delete appEnv.CI_COMMIT_SHA;
  delete appEnv.ATC_OWNED_PROBE_KEY;
  const child = spawn("pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: path.join(root, "apps", app), env: appEnv, detached: true, stdio: ["ignore", log, log],
  });
  child.ownedName = app;
  child.on("error", error => { child.spawnError = error; error.runtimeDiagnostic = evidence.end(error); });
  resources.children.push(child);
}
async function childCommand(env) {
  evidence.begin(stage, "database-checks");
  const child = spawn("bash", ["ci/gitlab/database-isolation.sh"], { cwd: root, env, detached: true, stdio: ["ignore", log, log] });
  child.ownedName = "database-checks";
  resources.children.push(child);
  return await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0 && signal === null) { evidence.end(); resolve(); }
      else reject(Object.assign(new Error("Mandatory database checks failed."), { status: code, signal }));
    });
  });
}
const lifecycle = createOwnedFinalizer({
  root, resources, receiptOutput, status, state, docker, evidence,
  captureDiagnostics() {
    evidence.data.ownedContainerState = observeOwnedContainers(resources, run, (args, options) => docker(args, { ...options, diagnostic: true }));
    evidence.data.ownedProcessState = resources.children.map(child => ({ family: child.ownedName, exitCode: child.exitCode, signal: child.signalCode }));
    if (resourceBounds) captureResources("final");
    if (state.successful && (evidence.data.ownedContainerState.some(row => row.observation !== "observed" || row.state?.running !== true || row.state?.oomKilled !== false)
      || resources.children.some(child => child.ownedName !== "database-checks" && (child.spawnError || child.exitCode != null || child.signalCode != null)))) {
      const error = Object.assign(new Error("An owned runtime exited before acceptance."), { code: "UNEXPECTED_EXIT" });
      evidence.data.failure = evidence.end(error);
      throw error;
    }
  },
  get run() { return run; },
  get log() { return log; },
  get temporary() { return temporary; },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => lifecycle.interrupt(signal));

try {
  initializeIsolationChecks(root);
  atomicEvidence(path.join(root, "ci-receipts/isolation-preparation.json"), { schema: 1, steps: [] });
  const source = checkedSource(root, process.env.CI_COMMIT_SHA);
  const generated = makeEnvironment(process.env);
  for (const directory of [root, path.join(root, "apps/main"), path.join(root, "apps/rag")]) {
    if (readdirSync(directory).some(name => /^\.env(?:$|\.(?:local|development|test|production)(?:\.local)?$)/.test(name))) {
      throw new Error("Owned apps require an environment-only checkout without loaded dotenv files.");
    }
  }
  mkdirSync(path.join(root, "ci-receipts"), { recursive: true });
  rmSync(receiptOutput, { force: true });
  temporary = mkdtempSync(path.join(existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), "atc-owned-isolation-"));
  mkdirSync(path.join(temporary, "docker-client"), { mode: 0o700 });
  log = openSync(path.join(temporary, "runtime.log"), "wx", 0o600);
  run = `atc-isolation-${process.env.CI_JOB_ID}-${randomBytes(6).toString("hex")}`;
  const env = generated.env;
  env.ATC_OWNED_EVIDENCE_DIR = temporary;
  status.commit = source.commit;
  status.tree = source.tree;
  status.jobId = process.env.CI_JOB_ID;
  status.run = run;
  if (!hosted) resourceBounds = createOwnedResourceBounds({ root, ...source, jobId: process.env.CI_JOB_ID, run,
    get containers() { return resources.containers; }, docker: (args, options) => docker(args, { ...options, diagnostic: true }) });
  command("bash", ["ci/gitlab/wait-docker-api.sh"], { substage: "docker-api", env: dockerEnv(), stdio: ["ignore", log, log] });
  const info = JSON.parse(docker(["info", "--format", "{{json .}}"]));
  if (!["aarch64", "arm64"].includes(info.Architecture) || (!hosted && !info.SecurityOptions.some(value => value.includes("rootless")))) {
    throw new Error("Owned isolation requires the ARM64 rootless job service.");
  }
  stage = "official-images";
  for (const image of new Set(Object.values(images))) docker(["pull", "--platform", "linux/arm64", image]);
  resources.network = true;
  // A rootful daemon publishes no ports from an internal network, and the launcher reaches every
  // service through a published port, so on a single-use GitHub VM the network is an ordinary bridge.
  docker(["network", "create", ...(hosted ? [] : ["--internal"]), "--label", `atc.owned-isolation=${run}`, run]);
  resources.volume = true;
  docker(["volume", "create", "--label", `atc.owned-isolation=${run}`, run]);
  stage = "managed-postgres";
  const pg = service("db", images.postgres, 768, { POSTGRES_PASSWORD: generated.password,
    POSTGRES_DB: "postgres", PGDATABASE: "postgres", PGPORT: "5432", POSTGRES_PORT: "5432" },
  ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "log_min_messages=fatal"],
  ["--publish", "15432:5432", "--mount", `type=volume,source=${run},target=/var/lib/postgresql/data`]);
  // The image's temporary initialization server accepts sockets before its final TCP server starts.
  await ready("managed-postgres", () => { docker(["exec", pg, "pg_isready", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres"]); return true; });
  // Assign passwords only to roles supplied by the pinned image. ATC does not use the external database-webhook component.
  const sql = (database, statement) => docker(["exec", "--interactive", pg, "psql", "--no-psqlrc", "-U", "supabase_admin", "-d", database,
    "--set", "ON_ERROR_STOP=1"], { input: statement });
  sql("postgres", ["authenticator", "pgbouncer", "supabase_auth_admin", "supabase_storage_admin"]
    .map(role => `ALTER USER ${role} WITH PASSWORD '${generated.password}';`).join("\n"));
  stage = "real-auth-schema";
  const auth = service("auth", images.auth, 128, {
    GOTRUE_API_HOST: "0.0.0.0", GOTRUE_API_PORT: "9999", API_EXTERNAL_URL: env.NEXT_PUBLIC_SUPABASE_URL,
    GOTRUE_DB_DRIVER: "postgres", GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:${generated.password}@db:5432/postgres`,
    GOTRUE_SITE_URL: env.APP_BASE_URL, GOTRUE_DISABLE_SIGNUP: "false", GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
    GOTRUE_MAILER_AUTOCONFIRM: "true", GOTRUE_JWT_SECRET: generated.jwtSecret, GOTRUE_JWT_EXP: "3600",
    GOTRUE_JWT_AUD: "authenticated", GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated", GOTRUE_JWT_ADMIN_ROLES: "service_role",
  }, [], ["--publish", "19999:9999"]);
  await ready("gotrue", () => httpOk("http://docker:19999/health"));
  // The image ships an empty `storage` schema: the storage service creates its tables, as GoTrue
  // does for `auth`. Main migrations and the RLS family need them, and the family uses the API.
  const storage = service("storage", images.storage, 384, {
    ANON_KEY: generated.anon, SERVICE_KEY: generated.service, AUTH_JWT_SECRET: generated.jwtSecret,
    PGRST_JWT_SECRET: generated.jwtSecret,
    DATABASE_URL: `postgresql://supabase_storage_admin:${generated.password}@db:5432/postgres`,
    FILE_SIZE_LIMIT: "52428800", STORAGE_BACKEND: "file", FILE_STORAGE_BACKEND_PATH: "/tmp/atc-storage",
    TENANT_ID: "stub", REGION: "stub", STORAGE_S3_REGION: "stub", GLOBAL_S3_BUCKET: "stub",
    ENABLE_IMAGE_TRANSFORMATION: "false", S3_PROTOCOL_ENABLED: "false",
  }, [], ["--publish", "15000:5000"]);
  await ready("storage", () => httpOk("http://docker:15000/status"));
  sql("postgres", `DO $$ BEGIN IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL
    OR to_regprocedure('storage.foldername(text)') IS NULL THEN RAISE EXCEPTION 'managed storage schema is incomplete'; END IF; END $$;`);
  docker(["stop", "--time", "15", auth]);
  docker(["stop", "--time", "15", storage]);
  // Clone the real managed schemas before either application's migrations are applied.
  // The image's pg_net and pg_cron workers stay attached to `postgres`, and a template may have no
  // other session: refuse them for the copy alone, then let them return.
  sql("template1", ["ALTER DATABASE postgres WITH ALLOW_CONNECTIONS false;",
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postgres';",
    // The image's `public` schema belongs to whoever owns the database, so the copy takes the
    // template's owner: otherwise the role that resets `postgres` cannot reset the copy.
    "SELECT format('CREATE DATABASE atc_rag_test WITH TEMPLATE postgres OWNER %I', pg_get_userbyid(datdba)) FROM pg_database WHERE datname = 'postgres' \\gexec",
    "ALTER DATABASE postgres WITH ALLOW_CONNECTIONS true;"].join("\n"));
  docker(["start", auth]);
  docker(["start", storage]);
  for (const [name, database, port] of [["rest-main", "postgres", 13000], ["rest-rag", "atc_rag_test", 13001]]) {
    service(name, images.rest, 128, { PGRST_DB_URI: `postgres://authenticator:${generated.password}@db:5432/${database}`,
      PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: generated.jwtSecret,
      PGRST_DB_USE_LEGACY_GUCS: "false", PGRST_DB_POOL: "5" }, [], ["--publish", `${port}:3000`]);
    await ready(name, () => httpOk(`http://docker:${port}/`));
  }
  service("redis", images.redis, 64, {}, ["redis-server", "--save", "", "--appendonly", "no", "--maxmemory", "32mb",
    "--maxmemory-policy", "noeviction"], ["--publish", "16379:6379"]);
  evidence.begin(stage, "gateway-main");
  resources.servers.push(await startGateway(54321, 13000, generated.anon, generated.service, 15000));
  evidence.end();
  evidence.begin(stage, "gateway-rag");
  resources.servers.push(await startGateway(54322, 13001, generated.anon, generated.service));
  evidence.end();
  evidence.begin(stage, "event-sink");
  resources.servers.push(await startEventSink(inngestSinkPort));
  evidence.end();
  await ready("storage", () => httpOk("http://docker:15000/status"));
  status.stages.push("managed-main-rag-auth-rest-ready");
  const key = randomBytes(32).toString("hex");
  const launchFile = path.join(temporary, "launch.json");
  writeFileSync(launchFile, JSON.stringify({ schema: 1, root, ...source, jobId: env.CI_JOB_ID, key,
    bindings: Object.fromEntries(bindingKeys.map(name => [name, env[name]])) }), { mode: 0o600, flag: "wx" });
  env.ATC_OWNED_RUNTIME_RECEIPT = launchFile;
  env.ATC_OWNED_PROBE_KEY = key;
  env.ATC_OWNED_SOURCE_TREE = source.tree;
  stage = "real-app-bootstrap";
  startApp("main", 3000, env);
  startApp("rag", 3001, env);
  await ready("main-provenance", async () => {
    const challenge = randomBytes(32).toString("hex");
    const response = await fetch(`${env.APP_BASE_URL}/api/health`, { headers: { "x-atc-isolation-challenge": challenge }, signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
    verifyOwnedHealth(await response.json(), { ...source, key, jobId: env.CI_JOB_ID }, challenge);
    return true;
  }, 180);
  await ready("rag", () => httpOk(`${env.RAG_SERVICE_URL}/api/health`), 180);
  status.stages.push("real-main-rag-apps-ready");
  stage = "mandatory-database-isolation";
  await childCommand({ ...env, NODE_OPTIONS: "--max-old-space-size=768" });
  evidence.begin(stage, "source-verification");
  checkedSource(root, process.env.CI_COMMIT_SHA);
  evidence.end();
  evidence.begin(stage, "receipt-verification");
  if (readFileSync(receiptOutput, "utf8").trim() !== source.commit) throw new Error("Database receipt does not match tested checkout.");
  status.stages.push("all-mandatory-isolation-checks-passed");
  state.successful = true;
} catch (error) {
  evidence.data.failure = error.runtimeDiagnostic ?? evidence.end(error);
  console.error(`ERROR: owned isolation failed during ${stage}; no acceptance receipt is valid.`);
  status.failedStage = stage;
} finally {
  if (!state.stopping) {
    await lifecycle.finalize();
  }
}
