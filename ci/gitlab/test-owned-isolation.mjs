import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assertBindings, bindingKeys, checkInputs, childBase, hostedRunner, images, makeEnvironment, providerInputs, resolveProviderInputs, inngestSinkPort, localInngest } from "./owned-isolation-config.mjs";
import { checkedSource, ownedHealth, readPrivateReceipt, verifyOwnedHealth } from "./owned-isolation-provenance.mjs";
import { removeOwnedDockerResources, retainOwnedReceipt } from "./owned-isolation-lifecycle.mjs";
import { startEventSink, startGateway } from "./owned-isolation-gateway.mjs";
import "./test-owned-isolation-cleanup.mjs";
import "./test-owned-isolation-startup.mjs";

const root = path.resolve(import.meta.dirname, "../..");
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--consumers"), "Unsupported owned-isolation test arguments.");
const fixture = mkdtempSync(path.join(tmpdir(), "atc-owned-proof-"));
const git = (...args) => execFileSync("git", args, { cwd: fixture, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let controls = 0;
const rejects = (operation, pattern) => { assert.throws(operation, pattern); controls++; };
try {
  mkdirSync(path.join(fixture, "ci/gitlab"), { recursive: true });
  mkdirSync(path.join(fixture, "apps/main"), { recursive: true });
  writeFileSync(path.join(fixture, ".gitignore"), "receipt.json\n");
  copyFileSync(path.join(root, "ci/gitlab/assert-git-metadata.sh"), path.join(fixture, "ci/gitlab/assert-git-metadata.sh"));
  writeFileSync(path.join(fixture, "source.txt"), "first\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=Owned fixture", "-c", "user.email=owned@example.invalid", "commit", "-qm", "Initial source");
  const source = checkedSource(fixture);
  const key = randomBytes(32).toString("hex");
  const challenge = randomBytes(32).toString("hex");
  const receipt = { schema: 1, root: fixture, ...source, key, jobId: "1234" };
  const receiptFile = path.join(fixture, "receipt.json");
  writeFileSync(receiptFile, JSON.stringify(receipt), { mode: 0o600 });
  const body = ownedHealth(receiptFile, challenge, path.join(fixture, "apps/main"));
  assert.equal(body.commit, source.commit);
  assert.deepEqual(verifyOwnedHealth(body, { ...source, jobId: "1234", key }, challenge), { commit: source.commit, source: "owned-ci" });
  for (const field of ["commit", "tree", "jobId", "key"]) {
    rejects(() => verifyOwnedHealth(body, { ...source, jobId: "1234", key, [field]: field === "jobId" ? "4321" : "f".repeat(field === "key" ? 64 : 40) }, challenge));
  }
  rejects(() => verifyOwnedHealth(body, { ...source, jobId: "1234", key }, "e".repeat(64)));
  rejects(() => verifyOwnedHealth({ ...body, commitSource: "vercel" }, { ...source, jobId: "1234", key }, challenge));
  rejects(() => ownedHealth(receiptFile, "", path.join(fixture, "apps/main")));
  rejects(() => checkedSource(fixture, "f".repeat(40)));
  writeFileSync(path.join(fixture, "source.txt"), "changed\n");
  rejects(() => ownedHealth(receiptFile, challenge, path.join(fixture, "apps/main")), /tracked changes/);
  git("checkout", "--", "source.txt");
  git("update-index", "--assume-unchanged", "source.txt");
  writeFileSync(path.join(fixture, "source.txt"), "hidden behind Git's stat cache\n");
  rejects(() => ownedHealth(receiptFile, challenge, path.join(fixture, "apps/main")), /source bytes/);
  git("update-index", "--no-assume-unchanged", "source.txt");
  git("checkout", "--", "source.txt");
  for (const variable of ["GIT_REPLACE_REF_BASE", "GIT_INDEX_FILE", "GIT_CONFIG_COUNT"]) {
    process.env[variable] = "";
    try { rejects(() => ownedHealth(receiptFile, challenge, path.join(fixture, "apps/main"))); }
    finally { delete process.env[variable]; }
  }
  for (const variable of ["VERCEL_GIT_COMMIT_SHA", "TEST_AUTH_BYPASS_SECRET"]) {
    process.env[variable] = "";
    try { rejects(() => ownedHealth(receiptFile, challenge, path.join(fixture, "apps/main"))); }
    finally { delete process.env[variable]; }
  }
  chmodSync(receiptFile, 0o644);
  rejects(() => readPrivateReceipt(receiptFile), /private/);
  chmodSync(receiptFile, 0o600);
  symlinkSync(receiptFile, path.join(fixture, "symlink.json"));
  rejects(() => readPrivateReceipt(path.join(fixture, "symlink.json")));
  writeFileSync(path.join(fixture, "source.txt"), "second\n");
  git("add", "source.txt");
  git("-c", "user.name=Owned fixture", "-c", "user.email=owned@example.invalid", "commit", "-qm", "Different source");
  rejects(() => ownedHealth(receiptFile, challenge, path.join(fixture, "apps/main")), /revision/);
  git("replace", git("rev-parse", "HEAD"), source.commit);
  rejects(() => checkedSource(fixture));
  git("replace", "-d", git("--no-replace-objects", "rev-parse", "HEAD"));

  // Shape-only sentinels exercise validation without contacting any provider or starting a service.
  const inputs = Object.fromEntries(providerInputs.map(name => [name, `unit-control-${name.toLowerCase()}-1234567890123456`]));
  Object.assign(inputs, { CI: "true", GITLAB_CI: "true", CI_JOB_ID: "1234", CI_COMMIT_SHA: source.commit,
    DOCKER_HOST: "tcp://docker:2375", DOCKER_TLS_CERTDIR: "", ATC_SUPABASE_CLI_VERSION: "2.109.1",
    ANTHROPIC_API_KEY: "sk-ant-unit-control-1234567890123456", OPENAI_API_KEY: "sk-unit-control-1234567890123456",
    STRIPE_WEBHOOK_SECRET: "whsec_unit-control-1234567890123456", STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_unit-control-connect-1234567890123456",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey,
    MICROSOFT_GRAPH_CLIENT_ID: "unit-control-client", MICROSOFT_GRAPH_CLIENT_SECRET: "unit-control-secret",
    STRIPE_TEST_SECRET_KEY: "sk_test_unit_control_1234567890123456", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_unit_control_1234567890123456" });
  checkInputs(inputs);
  // A GitHub-hosted runner is the only other accepted job identity (#664), and it changes nothing
  // else: the endpoint, the commit and the test-mode provider inputs are required exactly as on GitLab.
  const hosted = { ...inputs, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" };
  delete hosted.GITLAB_CI;
  checkInputs(hosted);
  assert.equal(hostedRunner(hosted), true);
  assert.deepEqual([childBase(hosted).GITHUB_ACTIONS, childBase(hosted).RUNNER_ENVIRONMENT], ["true", "github-hosted"]);
  for (const host of [{ GITHUB_ACTIONS: undefined }, { RUNNER_ENVIRONMENT: undefined }, { RUNNER_ENVIRONMENT: "self-hosted" },
    { GITHUB_ACTIONS: "TRUE" }, { GITHUB_ACTIONS: "1" }, { GITLAB_CI: "false", RUNNER_ENVIRONMENT: "self-hosted" }]) {
    assert.equal(hostedRunner({ ...hosted, ...host }), false);
    rejects(() => checkInputs({ ...hosted, ...host }), /exact CI job identity/);
  }
  assert.equal(hostedRunner({ ...hosted, GITLAB_CI: "true" }), false, "A job that claims both hosts is GitLab's and keeps every requirement.");
  assert.equal(hostedRunner(inputs), false);
  // The consumer's first act is the protected-ref gate, so it must receive the ref it is judged by (#656).
  const gate = env => spawnSync("bash", [path.join(root, "ci/gitlab/assert-protected-integration-ref.sh"), "push"], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  const pushed = { CI_PIPELINE_SOURCE: "push", CI_DEFAULT_BRANCH: "dev", CI_COMMIT_BRANCH: "dev", CI_COMMIT_REF_PROTECTED: "true" };
  for (const ref of [{ ...inputs, ...pushed }, { ...hosted, ...pushed },
    { ...inputs, ...pushed, CI_PIPELINE_SOURCE: "pipeline", CI_COMMIT_BRANCH: "release/1.2.3" }]) {
    assert.equal(gate(childBase(ref)).status, 0, "A protected dev push or triggered release must pass the consumer's gate.");
    for (const name of ["CI_COMMIT_BRANCH", "CI_COMMIT_REF_PROTECTED"]) {
      const dropped = childBase(ref);
      delete dropped[name];
      assert.equal(gate(dropped).status, 1, `${name} must reach the consumer.`);
    }
  }
  for (const change of [{ CI_COMMIT_REF_PROTECTED: "false" }, { CI_COMMIT_BRANCH: "feature/x" }, { CI_PIPELINE_SOURCE: "pipeline" }]) {
    assert.equal(gate(childBase({ ...hosted, ...pushed, ...change })).status, 1, "An unprotected or unreviewed ref must fail the same gate.");
  }
  for (const [change, pattern] of [[{ DOCKER_HOST: "unix:///var/run/docker.sock" }, /DinD endpoint/], [{ CI_COMMIT_SHA: "abc" }, /exact CI job identity/],
    [{ STRIPE_TEST_SECRET_KEY: "sk_live_unit_control_1234567890123456" }, /Stripe test-mode/], [{ ANTHROPIC_API_KEY: "ci-placeholder" }, /ANTHROPIC_API_KEY/],
    [{ TEST_AUTH_BYPASS_TOKEN: "x" }, /auth bypass/], [{ INNGEST_SIGNING_KEY: "" }, /INNGEST_SIGNING_KEY/]]) {
    rejects(() => checkInputs({ ...hosted, ...change }), pattern);
  }
  // The launcher consults the host in exactly four places: the containment proof (created and
  // captured), the rootless daemon and the internal network. A fifth use is a wider relaxation
  // and needs its own review.
  const launcher = readFileSync(path.join(root, "ci/gitlab/owned-isolation.mjs"), "utf8");
  assert.deepEqual(launcher.split("\n").filter(line => /\bhosted\b/.test(line) && !line.startsWith("const hosted = ")).map(line => line.trim().slice(0, 30)), [
    "resourceContainment: hosted ? ", "if (hosted) return;", "if (!hosted) resourceBounds = ", 'if (!["aarch64", "arm64"].incl',
    'docker(["network", "create", .']);
  assert.match(launcher, /\["network", "create", \.\.\.\(hosted \? \[\] : \["--internal"\]\),/);
  assert.match(launcher, /\(!hosted && !info\.SecurityOptions\.some\(value => value\.includes\("rootless"\)\)\)/);
  // The template copy fails while any session is attached, and the image's own workers always are:
  // they must be refused before they are ended, and admitted again only after the copy.
  const clone = ["ALLOW_CONNECTIONS false", "pg_terminate_backend(pid)", "CREATE DATABASE atc_rag_test WITH TEMPLATE postgres", "ALLOW_CONNECTIONS true"].map(text => launcher.indexOf(text));
  assert.deepEqual(clone, [...clone].sort((a, b) => a - b).filter(index => index >= 0));
  // The copy must be owned as the template is (the reset role owns `public` only through database
  // ownership), and psql must execute the generated statement rather than print it.
  assert.match(launcher, /"SELECT format\('CREATE DATABASE atc_rag_test WITH TEMPLATE postgres OWNER %I', pg_get_userbyid\(datdba\)\) FROM pg_database WHERE datname = 'postgres' \\\\gexec",/);
  // The image's `storage` schema is empty until the storage service has run. Its tables must exist
  // (and be proven to) before the template is copied and before any application migration, the
  // service may hold no session during the copy, and it must be answering again before acceptance.
  const storageOrder = ['service("storage", images.storage, 384,', 'ready("storage",', "to_regclass('storage.buckets') IS NULL",
    'docker(["stop", "--time", "15", storage]);', "CREATE DATABASE atc_rag_test WITH TEMPLATE postgres", 'docker(["start", storage]);',
    'await ready("storage", () => httpOk("http://docker:15000/status"));\n  status.stages.push("managed-main-rag-auth-rest-ready")',
    'stage = "real-app-bootstrap"'].map(text => launcher.indexOf(text));
  assert.deepEqual(storageOrder, [...storageOrder].sort((a, b) => a - b).filter(index => index >= 0));
  for (const [key, value] of [["DATABASE_URL", "`postgresql://supabase_storage_admin:${generated.password}@db:5432/postgres`"],
    ["AUTH_JWT_SECRET", "generated.jwtSecret"], ["ANON_KEY", "generated.anon"], ["SERVICE_KEY", "generated.service"], ["STORAGE_BACKEND", '"file"']]) {
    assert.ok(launcher.includes(`${key}: ${value}`), `The storage service must use only this job's generated ${key}.`);
  }
  // Only the gateway of the database the storage service is bound to forwards to it: the RAG
  // gateway answers 404 itself, while the main one reaches for its upstream (absent here: 502).
  for (const [storagePort, expected] of [[undefined, 404], [15000, 502]]) {
    const gateway = await startGateway(0, 13000, "anon-control", "service-control", storagePort);
    try {
      const base = `http://127.0.0.1:${gateway.address().port}`;
      const get = (route, apikey) => fetch(base + route, { headers: apikey ? { apikey } : {} }).then(response => response.status);
      assert.equal(await get("/storage/v1/bucket", "service-control"), expected);
      assert.equal(await get("/storage/v1/bucket"), 401, "Storage is behind the same API-key check as auth and REST.");
      assert.equal(await get("/storage/v1", "service-control"), 404);
      assert.equal(await get("/functions/v1/x", "anon-control"), 404);
      controls += 4;
    } finally { await new Promise(resolve => gateway.close(resolve)); }
  }
  const pemFile = path.join(fixture, "provider.pem");
  writeFileSync(pemFile, inputs.GITHUB_APP_PRIVATE_KEY, { mode: 0o600 });
  const fileInput = { ...inputs, ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE: pemFile };
  delete fileInput.GITHUB_APP_PRIVATE_KEY;
  assert.equal(resolveProviderInputs(fileInput).GITHUB_APP_PRIVATE_KEY, inputs.GITHUB_APP_PRIVATE_KEY);
  rejects(() => resolveProviderInputs({ ...fileInput, GITHUB_APP_PRIVATE_KEY: "" }), /exactly one/);
  chmodSync(pemFile, 0o644);
  rejects(() => resolveProviderInputs(fileInput), /private/);
  chmodSync(pemFile, 0o600);
  symlinkSync(pemFile, path.join(fixture, "provider-link.pem"));
  rejects(() => resolveProviderInputs({ ...fileInput, ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE: path.join(fixture, "provider-link.pem") }));
  const encodedInput = { ...inputs, ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(inputs.GITHUB_APP_PRIVATE_KEY).toString("base64") };
  delete encodedInput.GITHUB_APP_PRIVATE_KEY;
  assert.equal(resolveProviderInputs(encodedInput).GITHUB_APP_PRIVATE_KEY, inputs.GITHUB_APP_PRIVATE_KEY);
  assert.equal(resolveProviderInputs({ GITHUB_APP_PRIVATE_KEY: inputs.GITHUB_APP_PRIVATE_KEY.replaceAll("\n", "\\n") }).GITHUB_APP_PRIVATE_KEY, inputs.GITHUB_APP_PRIVATE_KEY);
  rejects(() => resolveProviderInputs({ ...encodedInput, ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE: pemFile }), /exactly one/);
  rejects(() => resolveProviderInputs({ ...encodedInput, ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64: "not base64" }), /base64/);
  rejects(() => resolveProviderInputs({ ...encodedInput, ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64: "aGVsbG8=" }), /roundtrip/);
  const graphAbsent = { ...inputs };
  delete graphAbsent.MICROSOFT_GRAPH_CLIENT_ID;
  delete graphAbsent.MICROSOFT_GRAPH_CLIENT_SECRET;
  rejects(() => checkInputs(graphAbsent), /MICROSOFT_GRAPH_CLIENT_ID/);
  const explicitFalse = { ...graphAbsent, OAUTH_MICROSOFT_ENABLED: "false" };
  checkInputs(explicitFalse);
  assert.equal(childBase(explicitFalse).OAUTH_MICROSOFT_ENABLED, "false");
  assert.equal(childBase(graphAbsent).OAUTH_MICROSOFT_ENABLED, undefined);
  if (process.argv.includes("--consumers")) {
    const schemaEnv = makeEnvironment(explicitFalse).env;
    const schemaCheck = `import {verifyEnvAtBoot} from ${JSON.stringify(pathToFileURL(path.join(root, "apps/main/src/lib/env.ts")).href)}; verifyEnvAtBoot();`;
    const schemaAccepted = spawnSync(process.execPath, ["--conditions=react-server", "--input-type=module", "-e", schemaCheck], { env: schemaEnv, encoding: "utf8" });
    assert.equal(schemaAccepted.status, 0, "The unchanged app schema must accept explicitly configured Microsoft-OAuth false.");
    delete schemaEnv.OAUTH_MICROSOFT_ENABLED;
    const schemaRejected = spawnSync(process.execPath, ["--conditions=react-server", "--input-type=module", "-e", schemaCheck], { env: schemaEnv, encoding: "utf8" });
    assert.notEqual(schemaRejected.status, 0);
    assert.match(schemaRejected.stderr, /MICROSOFT_GRAPH_CLIENT_ID/);
    controls++;
  }
  for (const name of providerInputs) rejects(() => checkInputs({ ...inputs, [name]: "" }), new RegExp(name));
  for (const bad of [{ DOCKER_HOST: "unix:///var/run/docker.sock" }, { DOCKER_HOST: "tcp://other:2375" },
    { DOCKER_CONTEXT: "" }, { DOCKER_CONFIG: "/somewhere" }, { DOCKER_TLS_VERIFY: "" }, { DOCKER_CERT_PATH: "" }, { DOCKER_API_VERSION: "" },
    { DOCKER_TLS_CERTDIR: "/certs" }, { TEST_AUTH_BYPASS_SECRET: "" }, { VERCEL_GIT_COMMIT_SHA: "" },
    { STRIPE_TEST_SECRET_KEY: "sk_live_" + "0".repeat(24) }, { CI_COMMIT_SHA: "wrong" }, { ATC_SUPABASE_CLI_VERSION: "latest" },
    { OPENAI_API_KEY: "sk-placeholder" }]) rejects(() => checkInputs({ ...inputs, ...bad }));
  const { env, jwtSecret } = makeEnvironment(inputs);
  const bindings = { ...receipt, bindings: Object.fromEntries(bindingKeys.map(name => [name, env[name]])) };
  assertBindings(env, bindings);
  // The proxy answers 404 on any host that is not the platform domain or a tenant's, so the
  // health sentinel and the cross-tenant probe are reachable only if the two agree.
  assert.equal(env.PLATFORM_PRIMARY_DOMAIN, new URL(env.APP_BASE_URL).hostname);
  // The cross-tenant probe reaches tenant B as `<slug>.<suffix>`: the proxy must resolve that host
  // to a slug, and must not mistake it for the platform host (which resolves no tenant for a bearer caller).
  assert.equal(new RegExp(env.PLATFORM_DOMAIN_REGEX).exec(`cross-tenant-probe-b.${env.CROSS_TENANT_TENANT_HOST_SUFFIX}`)?.[1], "cross-tenant-probe-b");
  assert.notEqual(`cross-tenant-probe-b.${env.CROSS_TENANT_TENANT_HOST_SUFFIX}`, env.PLATFORM_PRIMARY_DOMAIN);
  // A send must stay inside the job whatever key was supplied: the SDK takes its event endpoint
  // from INNGEST_EVENT_API_BASE_URL, then INNGEST_BASE_URL, and only then from INNGEST_DEV or the cloud.
  for (const name of ["INNGEST_BASE_URL", "INNGEST_EVENT_API_BASE_URL", "INNGEST_API_BASE_URL"]) {
    assert.equal(env[name], localInngest);
    assert.equal(makeEnvironment({ ...inputs, [name]: "https://inn.gs" }).env[name], localInngest, `${name} cannot be inherited`);
  }
  assert.deepEqual([new URL(localInngest).hostname, new URL(localInngest).port], ["127.0.0.1", String(inngestSinkPort)]);
  // The sink answers what the SDK's send requires (a JSON body with status 200 and ids) and nothing else.
  const sink = await startEventSink(0);
  try {
    const base = `http://127.0.0.1:${sink.address().port}`;
    const sent = await fetch(`${base}/e/any-key`, { method: "POST", body: '[{"name":"x","data":{}}]' });
    assert.deepEqual([sent.status, (await sent.json()).status], [200, 200]);
    assert.equal((await fetch(`${base}/e/any-key`)).status, 404);
    assert.equal((await fetch(`${base}/v1/anything`, { method: "POST", body: "{}" })).status, 404);
  } finally { await new Promise(resolve => sink.close(resolve)); }
  // An unsigned webhook call is refused (401) only where the secret exists; the Connect switch is
  // off so no route creates a connected account in the stored Stripe test account.
  for (const name of ["RESEND_WEBHOOK_SECRET", "RESEND_INBOUND_WEBHOOK_SECRET"]) {
    assert.match(env[name], /^whsec_.{40,}$/);
    assert.notEqual(env[name], makeEnvironment(inputs).env[name], `${name} is made per run`);
  }
  assert.notEqual(env.RESEND_WEBHOOK_SECRET, env.RESEND_INBOUND_WEBHOOK_SECRET);
  assert.equal(new URL(env.GMAIL_PUBSUB_AUDIENCE).origin, env.APP_BASE_URL);
  assert.equal(env.STRIPE_CONNECT_ONBOARDING_ENABLED, "false");
  assert.ok(!Object.hasOwn(env, "INNGEST_DEV"), "dev mode would drop the serve endpoint's signature check");
  for (const name of bindingKeys) rejects(() => assertBindings({ ...env, [name]: "https://foreign.invalid" }, bindings), /binding/);
  for (const name of ["SUPABASE_TEST_DB_URL", "SUPABASE_RAG_TEST_DB_URL"]) {
    const foreign = { ...env, [name]: "postgresql://postgres:private@production.invalid:5432/postgres" };
    rejects(() => assertBindings(foreign, { ...bindings, bindings: { ...bindings.bindings, [name]: foreign[name] } }), /outside/);
  }
  const scrubbed = childBase({ ...inputs, SUPABASE_PROD_DB_URL: "private", SUPABASE_DB_URL: "private", TEST_AUTH_BYPASS_SECRET: "private", VERCEL_GIT_COMMIT_SHA: "private" });
  for (const name of ["SUPABASE_PROD_DB_URL", "SUPABASE_DB_URL", "TEST_AUTH_BYPASS_SECRET", "VERCEL_GIT_COMMIT_SHA"]) assert.equal(scrubbed[name], undefined);
  const [header, payload, signature] = env.SUPABASE_SERVICE_ROLE_KEY.split(".");
  assert.equal(JSON.parse(Buffer.from(payload, "base64url")).role, "service_role");
  assert.equal(signature, createHmac("sha256", jwtSecret).update(`${header}.${payload}`).digest("base64url"));
  for (const image of Object.values(images)) assert.match(image, /@sha256:[0-9a-f]{64}$/);

  const run = "atc-isolation-1234-abcdef";
  const resources = { containers: [`${run}-db`], network: true, volume: true };
  const calls = [];
  const ownedDocker = args => { calls.push(args); return args.includes("inspect") ? run : ""; };
  assert.equal(removeOwnedDockerResources(resources, run, ownedDocker), true);
  assert.ok(calls.some(args => args[0] === "rm" && args.at(-1) === `${run}-db`));
  assert.equal(removeOwnedDockerResources(resources, run, args => args.includes("inspect") ? "another-run" : ""), false);
  assert.equal(removeOwnedDockerResources(resources, run, args => { if (args.includes("rm")) throw new Error("unavailable"); return args.includes("inspect") ? run : "still-present"; }), false);
  assert.equal(removeOwnedDockerResources(resources, run, args => args[0] === "ps" ? "still-present" : args.includes("inspect") ? run : ""), false);
  for (const [passed, cleaned] of [[true, false], [false, true], [false, false]]) {
    const output = path.join(fixture, "database.sha");
    writeFileSync(output, source.commit + "\n");
    assert.equal(retainOwnedReceipt(passed, cleaned, output), false);
    assert.throws(() => readFileSync(output), /ENOENT/);
    controls++;
  }
  controls += 3;

  // Reaching the real destructive consumer with a bad receipt must stop before pnpm.
  const bin = path.join(fixture, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "pnpm"), "#!/bin/sh\ntouch \"$CALLED\"\nexit 0\n", { mode: 0o755 });
  const called = path.join(fixture, "consumer-called");
  const stopped = spawnSync("bash", ["ci/gitlab/database-isolation.sh"], { cwd: root,
    env: { ...process.env, ...env, CI_PIPELINE_SOURCE: "push", CI_COMMIT_REF_PROTECTED: "true",
      CI_COMMIT_BRANCH: "dev", CI_DEFAULT_BRANCH: "dev", PATH: `${bin}:${process.env.PATH}`,
      ATC_OWNED_RUNTIME_RECEIPT: path.join(fixture, "missing"), CALLED: called }, encoding: "utf8" });
  assert.notEqual(stopped.status, 0);
  assert.throws(() => readFileSync(called), /ENOENT/);
  controls++;
  console.log(`OK: owned launch provenance, local binding, provider selection and destructive-consumer fence; ${controls} negative controls rejected.`);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
