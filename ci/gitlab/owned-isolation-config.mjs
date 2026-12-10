import { createHmac, createPrivateKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Native ARM64 manifests from the official repositories, not mutable tags.
export const images = Object.freeze({
  postgres: "supabase/postgres:17.6.1.136@sha256:a9946f08d31e8eb1149229c94e5c26603a9233116807cbbd93d75179cbac516a",
  auth: "supabase/gotrue:v2.196.0@sha256:93bfec0a41cfe3ed81d03c9c1c8807fd230b8ecea260cf999b8a7204ccc7d5cf",
  rest: "postgrest/postgrest:v14.17@sha256:b48f6387a6cab5013eb19401361a316a3a9cf7f4c2893ea98f54f8a3effbe178",
  redis: "redis:7.4.7-alpine@sha256:eaa5baba4031beadea0a970d578807f96ff6caf9282f1878f316059ed889a178",
  // The release Supabase CLI 2.109.1 (ATC_SUPABASE_CLI_VERSION) pairs with its Postgres 17.6.1 image.
  storage: "supabase/storage-api:v1.62.5@sha256:a82f97f86be04a93f6872b19acfc862aec14357f089687e738a02d2bec6eb86a",
});

export const providerInputs = Object.freeze([
  "STRIPE_TEST_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET",
  "STRIPE_CONNECT_WEBHOOK_SECRET", "INNGEST_SIGNING_KEY", "INNGEST_EVENT_KEY",
  "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID", "GITHUB_REPO_OWNER", "GITHUB_REPO_NAME",
]);
// The launcher's own event sink (startEventSink): it acknowledges and discards.
export const inngestSinkPort = 18288;
export const localInngest = `http://127.0.0.1:${inngestSinkPort}`;
const graphInputs = ["MICROSOFT_GRAPH_CLIENT_ID", "MICROSOFT_GRAPH_CLIENT_SECRET"];

/** File variables contain paths; expand only the explicitly named PEM input. */
export function resolveProviderInputs(source) {
  const env = { ...source };
  const formats = ["GITHUB_APP_PRIVATE_KEY", "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE", "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64"];
  if (formats.filter(name => Object.hasOwn(env, name)).length > 1) throw new Error("Supply exactly one GitHub App PEM representation.");
  if (Object.hasOwn(env, "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64")) {
    const encoded = env.ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64;
    if (typeof encoded !== "string" || encoded.length > 44000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("GitHub App PEM base64 input is invalid.");
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || bytes.length > 32768 || bytes.toString("base64") !== encoded
      || !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)
      || !bytes.toString("utf8").includes("-----BEGIN")) throw new Error("GitHub App PEM base64 roundtrip failed.");
    const directory = mkdtempSync(path.join(existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), "atc-owned-pem-"));
    try {
      const filename = path.join(directory, "github-app.pem");
      writeFileSync(filename, bytes, { mode: 0o600, flag: "wx" });
      env.GITHUB_APP_PRIVATE_KEY = readFileSync(filename, "utf8");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
  if (Object.hasOwn(env, "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE")) {
    if (Object.hasOwn(env, "GITHUB_APP_PRIVATE_KEY") || !path.isAbsolute(env.ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE ?? "")) {
      throw new Error("Supply exactly one direct or private-file GitHub App PEM input.");
    }
    const fd = openSync(env.ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600
        || stat.uid !== process.getuid?.() || stat.size > 32768) throw new Error("GitHub App PEM input must be a private bounded regular file.");
      env.GITHUB_APP_PRIVATE_KEY = readFileSync(fd, "utf8");
    } finally { closeSync(fd); }
  }
  if (typeof env.GITHUB_APP_PRIVATE_KEY === "string" && !env.GITHUB_APP_PRIVATE_KEY.includes("\n")) {
    env.GITHUB_APP_PRIVATE_KEY = env.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n", "\n");
  }
  if (env.GITHUB_APP_PRIVATE_KEY !== undefined) {
    try {
      if (Buffer.byteLength(env.GITHUB_APP_PRIVATE_KEY) > 32768) throw new Error();
      createPrivateKey(env.GITHUB_APP_PRIVATE_KEY);
    } catch { throw new Error("GitHub App PEM is not a valid bounded private key."); }
  }
  return env;
}

/**
 * A single-use GitHub-hosted VM (#664): no rootless daemon and no cgroup shared with other jobs,
 * so only there the rootless requirement and the containment proof are not applied. GITLAB_CI
 * wins, and a self-hosted GitHub runner is not this. @param {NodeJS.ProcessEnv} env
 */
export function hostedRunner(env) {
  return env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted" && env.GITLAB_CI !== "true";
}

/** Fail before provisioning; never include values in errors. @param {NodeJS.ProcessEnv} env */
export function checkInputs(env) {
  if (env.CI !== "true" || (env.GITLAB_CI !== "true" && !hostedRunner(env)) || !/^\d+$/.test(env.CI_JOB_ID ?? "")
    || !/^[0-9a-f]{40}$/.test(env.CI_COMMIT_SHA ?? "")) throw new Error("Owned isolation requires an exact CI job identity.");
  if (env.DOCKER_HOST !== "tcp://docker:2375" || env.DOCKER_TLS_CERTDIR !== "") {
    throw new Error("Owned isolation requires the private job's rootless DinD endpoint.");
  }
  if (["DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "DOCKER_API_VERSION"].some(name => Object.hasOwn(env, name))) {
    throw new Error("Owned isolation rejects inherited Docker endpoint/config overrides.");
  }
  if (Object.keys(env).some(k => k.startsWith("TEST_AUTH_BYPASS_")) || Object.hasOwn(env, "VERCEL_GIT_COMMIT_SHA")) {
    throw new Error("Owned isolation rejects auth bypass and provider provenance overrides.");
  }
  if (!/^\d+\.\d+\.\d+$/.test(env.ATC_SUPABASE_CLI_VERSION ?? "")) throw new Error("Exact Supabase CLI version required.");
  const required = [...providerInputs, ...(env.OAUTH_MICROSOFT_ENABLED === "false" ? [] : graphInputs)];
  for (const key of new Set([...required, ...graphInputs.filter(name => env[name] !== undefined)])) {
    if (!env[key]?.trim() || /placeholder|dummy|example|changeme|fake/i.test(env[key] ?? "")) {
      throw new Error(`Real test-scoped provider input required: ${key}`);
    }
  }
  if (!/^sk_test_\S{12,}$/.test(env.STRIPE_TEST_SECRET_KEY ?? "")
    || !/^pk_test_\S{12,}$/.test(env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "")) {
    throw new Error("Owned isolation requires Stripe test-mode credentials.");
  }
}

/** @param {string} role @param {string} secret */
export function localJwt(role, secret) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role, iss: "supabase", iat: now, exp: now + 3600 })}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

/** Explicit selection prevents recovered production aliases or bypasses leaking into children. @param {NodeJS.ProcessEnv} source */
export function childBase(source) {
  const result = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "CI", "GITLAB_CI", "GITHUB_ACTIONS", "RUNNER_ENVIRONMENT", "CI_JOB_ID", "CI_COMMIT_SHA",
    "CI_PROJECT_DIR", "CI_PIPELINE_SOURCE", "CI_DEFAULT_BRANCH", "CI_COMMIT_BRANCH", "CI_COMMIT_REF_PROTECTED", "CI_MERGE_REQUEST_TARGET_BRANCH_NAME",
    "CI_PROJECT_ID", "CI_MERGE_REQUEST_PROJECT_ID", "ATC_SUPABASE_CLI_VERSION", "DOCKER_HOST", "DOCKER_TLS_CERTDIR",
    "ATC_COMPARISON_BASE_SHA", "ATC_COMPARISON_BASE_BRANCH", "POLICY_SNAPSHOT_BASE_REF", "MIGRATION_COLLISION_BASE_REF",
    "MEMORY_COLLISION_BASE_REF", "MIGRATION_LEDGER_BASE_REF", "OAUTH_MICROSOFT_ENABLED", ...graphInputs, ...providerInputs]) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

/** All generated credentials authenticate only services created by this job. @param {NodeJS.ProcessEnv} source */
export function makeEnvironment(source) {
  source = resolveProviderInputs(source);
  checkInputs(source);
  const password = randomBytes(32).toString("hex");
  const jwtSecret = randomBytes(32).toString("hex");
  const anon = localJwt("anon", jwtSecret);
  const service = localJwt("service_role", jwtSecret);
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const env = {
    ...childBase(source), NODE_ENV: "development", NODE_OPTIONS: "--max-old-space-size=1024",
    NEXT_TELEMETRY_DISABLED: "1", PLATFORM_PRIMARY_DOMAIN: "127.0.0.1",
    PLATFORM_DOMAIN_REGEX: "^([a-z0-9-]+)\\.localhost$", PLATFORM_ENV: "development",
    // The apps answer on one address; a tenant is reached by its Host under this domain.
    CROSS_TENANT_TENANT_HOST_SUFFIX: "localhost",
    // The probe reaches routes that send events. Whatever key was supplied, the client's event
    // and API endpoints are the launcher's sink, so a send succeeds and goes nowhere (#696: a
    // route whose send failed answered 500, which the probe cannot tell from a real fault).
    INNGEST_BASE_URL: localInngest, INNGEST_EVENT_API_BASE_URL: localInngest,
    INNGEST_API_BASE_URL: localInngest,
    // Each webhook refuses an unsigned call only once its secret exists; without one it answers
    // 500. Nothing outside the job knows these values, so nothing can sign for them.
    RESEND_WEBHOOK_SECRET: `whsec_${randomBytes(32).toString("base64")}`,
    RESEND_INBOUND_WEBHOOK_SECRET: `whsec_${randomBytes(32).toString("base64")}`,
    GMAIL_PUBSUB_AUDIENCE: "http://127.0.0.1:3000/api/webhooks/gmailpubsub",
    // The stored Stripe account is a test-mode one without Connect: creating a connected account
    // there fails, and the job has no business creating provider accounts anyway.
    STRIPE_CONNECT_ONBOARDING_ENABLED: "false",
    APP_BASE_URL: "http://127.0.0.1:3000", NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
    MAIN_APP_URL: "http://127.0.0.1:3000", RAG_SERVICE_URL: "http://127.0.0.1:3001",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_RAG_URL: "http://127.0.0.1:54322",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anon, SUPABASE_RAG_ANON_KEY: anon,
    SUPABASE_SERVICE_ROLE_KEY: service, SUPABASE_RAG_SERVICE_ROLE_KEY: service,
    SUPABASE_TEST_DB_URL: `postgresql://postgres:${password}@docker:15432/postgres`,
    SUPABASE_RAG_TEST_DB_URL: `postgresql://postgres:${password}@docker:15432/atc_rag_test`,
    SUPABASE_JWT_SECRET: jwtSecret, REDIS_URL: "redis://docker:16379",
    STRIPE_SECRET_KEY: source.STRIPE_TEST_SECRET_KEY,
    SERVICE_JWT_PRIVATE_KEY: keys.privateKey, SERVICE_JWT_PUBLIC_KEY: keys.publicKey,
    SERVICE_JWT_KEY_ID_CURRENT: "owned-ci", SERVICE_JWT_ACCEPTED_KEY_IDS: "owned-ci",
    MAIN_APP_ADMIN_API_KEY_CURRENT: randomBytes(32).toString("hex"), RAG_WEBHOOK_SECRET_CURRENT: randomBytes(32).toString("hex"),
    CRON_SECRET: randomBytes(32).toString("hex"), ANON_COOKIE_SECRET: randomBytes(32).toString("hex"),
    PLATFORM_PEPPER: randomBytes(32).toString("hex"), INVITATION_TOKEN_HMAC_KEY: randomBytes(32).toString("base64"),
    APP_ENCRYPTION_KEY_CURRENT: randomBytes(32).toString("base64"), APP_ENCRYPTION_KEY_ID_CURRENT: "owned-ci",
    FORENSICS_ENCRYPTION_KEY_CURRENT: randomBytes(32).toString("base64"), FORENSICS_ENCRYPTION_KEY_ID_CURRENT: "owned-ci",
    CROSS_TENANT_FIXTURES: "true", ATC_OWNED_ISOLATION: "true",
  };
  env.SUPABASE_DB_URL = env.SUPABASE_TEST_DB_URL;
  env.SUPABASE_RAG_DB_URL = env.SUPABASE_RAG_TEST_DB_URL;
  env.RAG_SUPABASE_DB_URL = env.SUPABASE_RAG_TEST_DB_URL;
  return { env, password, jwtSecret, anon, service };
}

export const bindingKeys = Object.freeze([
  "SUPABASE_TEST_DB_URL", "SUPABASE_RAG_TEST_DB_URL", "SUPABASE_DB_URL", "SUPABASE_RAG_DB_URL", "RAG_SUPABASE_DB_URL",
  "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_RAG_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_RAG_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_RAG_SERVICE_ROLE_KEY", "APP_BASE_URL", "RAG_SERVICE_URL", "REDIS_URL",
]);

/** @param {NodeJS.ProcessEnv} env @param {{bindings:Record<string,string>,commit:string,jobId:string}} receipt */
export function assertBindings(env, receipt) {
  if (env.ATC_OWNED_ISOLATION !== "true" || env.CI_COMMIT_SHA !== receipt.commit || env.CI_JOB_ID !== receipt.jobId) {
    throw new Error("Owned consumer identity does not match its launch.");
  }
  for (const key of bindingKeys) {
    if (!env[key] || env[key] !== receipt.bindings[key]) throw new Error(`Owned consumer binding changed: ${key}`);
  }
  for (const [key, database] of [["SUPABASE_TEST_DB_URL", "postgres"], ["SUPABASE_RAG_TEST_DB_URL", "atc_rag_test"]]) {
    const url = new URL(env[key]);
    if (url.protocol !== "postgresql:" || url.hostname !== "docker" || url.port !== "15432"
      || url.username !== "postgres" || url.pathname !== `/${database}` || url.search || url.hash) {
      throw new Error(`Owned database is outside the disposable service: ${key}`);
    }
  }
  if (env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:54321" || env.SUPABASE_RAG_URL !== "http://127.0.0.1:54322"
    || env.APP_BASE_URL !== "http://127.0.0.1:3000" || env.RAG_SERVICE_URL !== "http://127.0.0.1:3001"
    || env.REDIS_URL !== "redis://docker:16379") throw new Error("Owned HTTP/cache endpoints are not local services.");
}
