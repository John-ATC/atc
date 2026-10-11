import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bindingKeys, images, makeEnvironment } from "./owned-isolation-config.mjs";
import { checkedSource, verifyOwnedHealth } from "./owned-isolation-provenance.mjs";
import { startGateway } from "./owned-isolation-gateway.mjs";
import { removeOwnedDockerResources, retainOwnedReceipt } from "./owned-isolation-lifecycle.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const resources = { containers: [], children: [], servers: [], network: false, volume: false };
let stage = "preflight";
let temporary;
let log;
let run;
let successful = false;
const receiptOutput = path.join(root, "ci-receipts/database.sha");
const status = { schema: 1, passed: false, stages: [], cleanup: false, images,
  declaredResourceCaps: { jobMiB: 3072, jobCpu: 3, serviceMiB: 1536, serviceCpu: 1,
    postgresMiB: 768, authMiB: 128, restEachMiB: 128, redisMiB: 64, appHeapEachMiB: 1024 } };

function command(executable, args, options = {}) {
  return execFileSync(executable, args, { cwd: root, encoding: "utf8", timeout: 180_000,
    stdio: ["pipe", "pipe", log ?? "pipe"], maxBuffer: 1024 * 1024, ...options });
}
function dockerEnv() {
  return { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG,
    DOCKER_HOST: "tcp://docker:2375", DOCKER_TLS_CERTDIR: "", DOCKER_CONFIG: path.join(temporary, "docker-client") };
}
function docker(args, options) {
  return command("docker", ["--config", path.join(temporary, "docker-client"), "--host", "tcp://docker:2375", ...args], { ...options, env: dockerEnv() });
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
    "--env-file", privateEnv(name, env), ...extra, image, ...args]);
  return fullName;
}
async function ready(label, condition, seconds = 90) {
  for (let i = 0; i < seconds; i++) {
    if (resources.children.some(child => child.exitCode !== null)) throw new Error("An owned app exited.");
    try { if (await condition()) return; } catch { /* readiness failures remain private */ }
    await delay(1000);
  }
  throw new Error(`Owned service did not become ready: ${label}`);
}
async function httpOk(url) {
  return (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok;
}
function startApp(app, port, env) {
  const appEnv = { ...env };
  // The actual Git checkout supplies provenance; the expected event SHA stays with the verifier.
  delete appEnv.CI_COMMIT_SHA;
  delete appEnv.ATC_OWNED_PROBE_KEY;
  const child = spawn("pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: path.join(root, "apps", app), env: appEnv, detached: true, stdio: ["ignore", log, log],
  });
  child.on("error", () => {});
  resources.children.push(child);
}
async function childCommand(env) {
  const child = spawn("bash", ["ci/gitlab/database-isolation.sh"], { cwd: root, env, detached: true, stdio: ["ignore", log, log] });
  resources.children.push(child);
  return await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 && signal === null ? resolve() : reject(new Error("Mandatory database checks failed.")));
  });
}
async function cleanup() {
  let okay = true;
  for (const child of resources.children) {
    if (!child.pid) continue;
    try { process.kill(-child.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") okay = false; }
  }
  await delay(1000);
  for (const child of resources.children) {
    if (!child.pid) continue;
    try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") okay = false; }
  }
  await delay(200);
  for (const child of resources.children) {
    if (!child.pid) continue;
    try { process.kill(-child.pid, 0); okay = false; } catch (error) { if (error.code !== "ESRCH") okay = false; }
  }
  for (const server of resources.servers) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (!removeOwnedDockerResources(resources, run, docker)) okay = false;
  if (log !== undefined) closeSync(log);
  if (temporary) rmSync(temporary, { recursive: true, force: true });
  return okay;
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  if (stopping) return;
  stopping = true;
  successful = false;
  void cleanup().finally(() => { rmSync(receiptOutput, { force: true }); process.exit(1); });
});

try {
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
  status.commit = source.commit;
  status.tree = source.tree;
  status.jobId = process.env.CI_JOB_ID;
  status.run = run;
  command("bash", ["ci/gitlab/wait-docker-api.sh"], { env: dockerEnv(), stdio: ["ignore", log, log] });
  const info = JSON.parse(docker(["info", "--format", "{{json .}}"]));
  if (!["aarch64", "arm64"].includes(info.Architecture) || !info.SecurityOptions.some(value => value.includes("rootless"))) {
    throw new Error("Owned isolation requires the ARM64 rootless job service.");
  }
  stage = "official-images";
  for (const image of new Set(Object.values(images))) docker(["pull", "--platform", "linux/arm64", image]);
  resources.network = true;
  docker(["network", "create", "--internal", "--label", `atc.owned-isolation=${run}`, run]);
  resources.volume = true;
  docker(["volume", "create", "--label", `atc.owned-isolation=${run}`, run]);
  stage = "managed-postgres";
  const pg = service("db", images.postgres, 768, { POSTGRES_PASSWORD: generated.password,
    POSTGRES_DB: "postgres", PGDATABASE: "postgres", PGPORT: "5432", POSTGRES_PORT: "5432" },
  ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "log_min_messages=fatal"],
  ["--publish", "15432:5432", "--mount", `type=volume,source=${run},target=/var/lib/postgresql/data`]);
  await ready("managed-postgres", () => { docker(["exec", pg, "pg_isready", "-U", "postgres"]); return true; });
  // These are the official self-hosted managed role password assignments, not application grants.
  const sql = (database, statement) => docker(["exec", "--interactive", pg, "psql", "--no-psqlrc", "-U", "supabase_admin", "-d", database,
    "--set", "ON_ERROR_STOP=1"], { input: statement });
  sql("postgres", ["authenticator", "pgbouncer", "supabase_auth_admin", "supabase_functions_admin", "supabase_storage_admin"]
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
  docker(["stop", "--time", "15", auth]);
  // Clone the real managed schemas before either application's migrations are applied.
  sql("template1", "CREATE DATABASE atc_rag_test WITH TEMPLATE postgres;");
  docker(["start", auth]);
  for (const [name, database, port] of [["rest-main", "postgres", 13000], ["rest-rag", "atc_rag_test", 13001]]) {
    service(name, images.rest, 128, { PGRST_DB_URI: `postgres://authenticator:${generated.password}@db:5432/${database}`,
      PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: generated.jwtSecret,
      PGRST_DB_USE_LEGACY_GUCS: "false", PGRST_DB_POOL: "5" }, [], ["--publish", `${port}:3000`]);
    await ready(name, () => httpOk(`http://docker:${port}/`));
  }
  service("redis", images.redis, 64, {}, ["redis-server", "--save", "", "--appendonly", "no", "--maxmemory", "32mb",
    "--maxmemory-policy", "noeviction"], ["--publish", "16379:6379"]);
  resources.servers.push(await startGateway(54321, 13000, generated.anon, generated.service));
  resources.servers.push(await startGateway(54322, 13001, generated.anon, generated.service));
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
  checkedSource(root, process.env.CI_COMMIT_SHA);
  if (readFileSync(receiptOutput, "utf8").trim() !== source.commit) throw new Error("Database receipt does not match tested checkout.");
  status.stages.push("all-mandatory-isolation-checks-passed");
  successful = true;
} catch {
  console.error(`ERROR: owned isolation failed during ${stage}; no acceptance receipt is valid.`);
  status.failedStage = stage;
} finally {
  if (!stopping) {
    status.cleanup = await cleanup();
    status.passed = retainOwnedReceipt(successful, status.cleanup, receiptOutput);
    mkdirSync(path.join(root, "ci-receipts"), { recursive: true });
    writeFileSync(path.join(root, "ci-receipts/owned-isolation.json"), JSON.stringify(status, null, 2) + "\n");
    if (!status.passed) process.exitCode = 1;
    else console.log("Owned main/RAG isolation passed and all disposable resources were removed.");
  }
}
