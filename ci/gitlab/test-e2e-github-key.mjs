import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const fixture = mkdtempSync(path.join(tmpdir(), "atc-e2e-key-"));
const bin = path.join(fixture, "bin"), calls = path.join(fixture, "calls.jsonl");
const dockerState = path.join(fixture, "docker-state.json");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
const encoded = Buffer.from(pem).toString("base64");
const digest = value => createHash("sha256").update(value).digest("hex");
const environment = { PATH: `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}`,
  CI: "true", GITLAB_CI: "true", CI_JOB_ID: "1234", CI_COMMIT_SHA: "a".repeat(40),
  CI_JOB_NAME: "e2e_local", CI_ENVIRONMENT_NAME: "local-e2e", CI_PIPELINE_SOURCE: "push",
  CI_COMMIT_REF_PROTECTED: "true", CI_COMMIT_BRANCH: "trunk", CI_DEFAULT_BRANCH: "trunk",
  ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: encoded,
  ATC_PGVECTOR_IMAGE: `pgvector/pgvector@sha256:${"b".repeat(64)}`, POSTGREST_SHA256: "c".repeat(64) };
const invalid = [
  ["missing", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: undefined }],
  ["empty", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: "" }],
  ["invalid-base64", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: "not base64" }],
  ["noncanonical-base64", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: `${encoded}\n` }],
  ["unbounded-encoded", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: "A".repeat(44004) }],
  ["unbounded-decoded", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from("a".repeat(32769)).toString("base64") }],
  ["invalid-utf8", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.concat([Buffer.from(pem), Buffer.from([255])]).toString("base64") }],
  ["fake-pem", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from("-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----\n").toString("base64") }],
  ["public-key", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(pem.replaceAll("PRIVATE KEY", "PUBLIC KEY")).toString("base64") }],
  ["multiple-keys", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(pem + pem).toString("base64") }],
  ["shell-payload", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(`${pem}$(touch unsafe)\n`).toString("base64") }],
  ["file-path", { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: "/private/credential.pem" }],
  ["missing-scope", { CI_ENVIRONMENT_NAME: undefined }],
  ["foreign-scope", { CI_ENVIRONMENT_NAME: "isolation-tests" }],
  ["foreign-job", { CI_JOB_NAME: "database_isolation" }],
  ["merge-request", { CI_PIPELINE_SOURCE: "merge_request_event" }],
  ["unprotected-ref", { CI_COMMIT_REF_PROTECTED: "false" }],
  ["untrusted-branch", { CI_COMMIT_BRANCH: "feature/untrusted" }],
  // Only a release branch may run from a triggered pipeline (#652).
  ["triggered-default-branch", { CI_PIPELINE_SOURCE: "pipeline" }],
];
for (const name of ["GITHUB_APP_PRIVATE_KEY", "ATC_E2E_GITHUB_APP_PRIVATE_KEY",
  "ATC_E2E_GITHUB_APP_PRIVATE_KEY_FILE", "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE",
  "ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64"]) {
  for (const value of ["", "/private/unsafe-input"]) invalid.push([`unsupported-${name}-${value ? "set" : "empty"}`, { [name]: value }]);
}
const run = (command, args, changes = {}) => spawnSync(command, args, {
  cwd: fixture, env: Object.fromEntries(Object.entries({ ...environment, ...changes }).filter(([, value]) => value !== undefined)),
  encoding: "utf8", timeout: 10000,
});
const helper = "ci/gitlab/e2e-github-key.mjs", shell = "ci/gitlab/e2e-local.sh";
const observations = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
const noLeak = result => {
  assert.ok(!`${result.stdout}${result.stderr}`.includes(encoded), "encoded credential leaked");
  assert.ok(!`${result.stdout}${result.stderr}`.includes("-----BEGIN"), "decoded credential leaked");
};
function rejectedBeforeServices(changes) {
  rmSync(calls, { force: true });
  const result = run("bash", ["-x", shell], changes);
  assert.equal(result.status, 1, "unsafe credential must fail the production entry point");
  assert.match(result.stderr, /protected ref|protected default or release push|protected default\/release push|one valid bounded PEM private key/);
  const preflight = observations();
  const untrustedRef = changes.CI_PIPELINE_SOURCE === "merge_request_event"
    || changes.CI_COMMIT_REF_PROTECTED === "false" || changes.CI_COMMIT_BRANCH === "feature/untrusted"
    || changes.CI_PIPELINE_SOURCE === "pipeline";
  assert.deepEqual(preflight.map(step => step.command), untrustedRef ? [] : ["verify-revision.sh", "verify-revision.sh"],
    "untrusted refs must fail before source/credential consumers; invalid PEM may run only local source checks");
  noLeak(result);
}
try {
  mkdirSync(path.join(fixture, "ci/gitlab"), { recursive: true }); mkdirSync(bin);
  for (const file of ["e2e-local.sh", "e2e-resource-bounds.sh", "e2e-github-key.mjs", "owned-isolation-config.mjs", "runtime-evidence.mjs", "assert-protected-integration-ref.sh", "assert-git-metadata.sh", "require-vars.sh", "wait-docker-api.sh"])
    copyFileSync(path.join(root, "ci/gitlab", file), path.join(fixture, "ci/gitlab", file));
  // Collection policy has its own production tests; this fixture checks that both shell gates are mandatory.
  writeFileSync(path.join(fixture, "ci/gitlab/owned-resource-bounds.mjs"), `process.exit(process.env.FIXTURE_RESOURCE_FAILURE === process.argv[3] ? 41 : 0);`);
  assert.equal(run("git", ["init", "-q"]).status, 0);
  const stub = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const command = path.basename(process.argv[1]), args = process.argv.slice(2);
const stateFile = ${JSON.stringify(dockerState)}, volume = 'd'.repeat(64);
let state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({command, args,
  keyHash: crypto.createHash("sha256").update(process.env.GITHUB_APP_PRIVATE_KEY || "").digest("hex"),
  encodedRemoved: !Object.hasOwn(process.env, "ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64")}) + "\\n");
if (command === "prepare-postgrest.sh") fs.mkdirSync(".ci-bin", {recursive:true});
if (command === "pnpm" && args[1] === "scripts/print-test-jwts.ts") process.stdout.write("NEXT_PUBLIC_SUPABASE_ANON_KEY=local-generated\\nSUPABASE_SERVICE_ROLE_KEY=local-generated\\n");
if (command === "pnpm" && args.join(" ") === "exec playwright test") process.exit(Number(process.env.FIXTURE_PLAYWRIGHT_EXIT || 0));
if (command === "docker" && args[0] === "run") { state = {container:true,volume:true,foreignVolume:true,ready:0}; save(); }
if (command === "docker" && args[0] === "inspect") {
  if(args[2].includes('.Mounts')) {
    if(process.env.FIXTURE_MOUNTS_UNAVAILABLE) process.exit(7);
    process.stdout.write(volume+'\\n');
  } else process.stdout.write(args[2].startsWith('{"') ? JSON.stringify({owner:process.env.ATC_E2E_RESOURCE_RUN,image:'sha256:'+'b'.repeat(64),state:{Status:'exited',Running:false,ExitCode:17,OOMKilled:false}}) : process.env.FIXTURE_FOREIGN_OWNER ? 'foreign-run' : process.env.ATC_E2E_RESOURCE_RUN);
}
if (command === "docker" && args[0] === "exec" && process.env.FIXTURE_EARLY_EXIT === "true") process.exit(1);
if (command === "docker" && args[0] === "exec" && args.includes('pg_isready')) {
  state.ready++; save();
  const tcp = args.includes('-h') && args[args.indexOf('-h')+1] === '127.0.0.1' && args.includes('-p') && args[args.indexOf('-p')+1] === '5432';
  if(tcp && (process.env.FIXTURE_UNIX_ONLY || (process.env.FIXTURE_TCP_FINAL_DOWN && state.ready > 1))) process.exit(1);
}
if (command === "docker" && args[0] === "rm") {
  if(process.env.FIXTURE_CLEANUP_EXIT) process.exit(Number(process.env.FIXTURE_CLEANUP_EXIT));
  state.container = false;
  if(args.includes('--volumes') && !process.env.FIXTURE_VOLUME_LEAK) state.volume = false;
  save();
}
if (command === "docker" && args[0] === "volume") {
  if(args.join(' ') !== 'volume ls --quiet --filter name=^'+volume+'$') process.exit(8);
  if(process.env.FIXTURE_VOLUME_QUERY_UNAVAILABLE) process.exit(7);
  if(state.volume) process.stdout.write(volume+'\\n');
}
if (command === "docker" && args[0] === "ps" && state.container) process.stdout.write('owned-container-id');
`;
  for (const command of ["docker", "pnpm", "createdb", "psql", "sleep"])
    writeFileSync(path.join(bin, command), stub, { mode: 0o755 });
  for (const command of ["prepare-postgrest.sh", "verify-revision.sh"])
    writeFileSync(path.join(fixture, "ci/gitlab", command), stub, { mode: 0o755 });
  for (const app of ["main", "rag"]) {
    const migrations = path.join(fixture, "apps", app, "supabase/migrations");
    mkdirSync(migrations, { recursive: true }); writeFileSync(path.join(migrations, "fixture.sql"), "SELECT 1;\n");
  }
  for (const valid of [pem, privateKey.export({ type: "pkcs1", format: "pem" }), pem.replaceAll("\n", "\r\n")]) {
    const result = run(process.execPath, [helper], { ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(valid).toString("base64") });
    assert.equal(result.status, 0, "valid private PEM rejected");
    assert.ok(result.stdout === valid, "private PEM changed during decoding");
    assert.equal(result.stderr, "");
  }
  const triggeredRelease = run(process.execPath, [helper], { CI_PIPELINE_SOURCE: "pipeline", CI_COMMIT_BRANCH: "release/1.2.3" });
  assert.equal(triggeredRelease.status, 0, "a triggered release pipeline must get the E2E key");
  assert.equal(triggeredRelease.stdout, pem);
  for (const changes of [
    { CI_PIPELINE_SOURCE: "merge_request_event" },
    { CI_PIPELINE_SOURCE: "pipeline" },
    { CI_PIPELINE_SOURCE: "pipeline", CI_COMMIT_BRANCH: "release/1.2.3", CI_COMMIT_REF_PROTECTED: "false" },
    { CI_COMMIT_REF_PROTECTED: "false" },
    { CI_COMMIT_BRANCH: "feature/untrusted" },
  ]) {
    const untrusted = run(process.execPath, [helper], changes);
    assert.equal(untrusted.status, 1, "private key decoder must reject an untrusted ref even when called directly");
    assert.match(untrusted.stderr, /protected default\/release push/);
    noLeak(untrusted);
  }
  for (const [, changes] of invalid) rejectedBeforeServices(changes);
  const extraArgument = run(process.execPath, [helper, "--file", "/private/unsafe-input"]);
  assert.equal(extraArgument.status, 1); noLeak(extraArgument);
  rmSync(calls, { force: true });
  const accepted = run("bash", ["-xv", shell]);
  assert.equal(accepted.status, 0, "valid bounded key must reach the complete local E2E command sequence"); noLeak(accepted);
  const steps = observations().filter(step => !(step.command === "docker" && ["inspect", "volume"].includes(step.args[0])));
  const container = steps[2].args[3];
  assert.match(container, /^atc-e2e-1234-[0-9a-f]{12}$/);
  assert.equal(steps[0].command, "verify-revision.sh");
  assert.equal(steps[0].keyHash, digest(""), "the initial source check must run before decoding the key");
  assert.equal(steps[0].encodedRemoved, false, "the encoded key is not removed until after validation");
  for (const step of steps.slice(1)) {
    assert.equal(step.keyHash, digest(pem.trimEnd()), "consumer received a different private key");
    assert.equal(step.encodedRemoved, true, "encoded alias must not reach children");
  }
  assert.deepEqual(steps.map(({ command, args }) => `${command} ${args.join(" ")}`), [
    `verify-revision.sh ${environment.CI_COMMIT_SHA}`,
    "docker info", `docker run --detach --name ${container} --label atc.e2e=${container} --label atc.owned-isolation=${container} -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_USER=postgres -e POSTGRES_DB=postgres -p 5432:5432 ${environment.ATC_PGVECTOR_IMAGE}`,
    `docker exec ${container} pg_isready -h 127.0.0.1 -p 5432 -U postgres`, `docker exec ${container} pg_isready -h 127.0.0.1 -p 5432 -U postgres`,
    "prepare-postgrest.sh ", "pnpm tsx scripts/print-test-jwts.ts", "pnpm exec playwright install chromium --with-deps",
    "createdb atc_main_test", "createdb atc_rag_test", "psql -d atc_rag_test -c CREATE EXTENSION IF NOT EXISTS vector;",
    "psql -d atc_main_test -f scripts/local-pg-bootstrap.sql", "psql -d atc_rag_test -f scripts/local-pg-bootstrap.sql",
    "psql -v ON_ERROR_STOP=1 -d atc_main_test -f apps/main/supabase/migrations/fixture.sql",
    "psql -v ON_ERROR_STOP=1 -d atc_rag_test -f apps/rag/supabase/migrations/fixture.sql",
    "psql -v ON_ERROR_STOP=1 -d atc_main_test -f scripts/local-pg-grants.sql",
    "pnpm tsx scripts/seed-tier2-test.ts", "pnpm rls:coverage", "pnpm check:tenant-scoped-columns",
    `verify-revision.sh ${environment.CI_COMMIT_SHA}`, "pnpm exec playwright test",
    `verify-revision.sh ${environment.CI_COMMIT_SHA}`, `docker rm -f --volumes ${container}`,
  ]);
  assert.deepEqual(JSON.parse(readFileSync(dockerState, "utf8")), {container:false,volume:false,foreignVolume:true,ready:2});
  const failedTests = run("bash", [shell], { FIXTURE_PLAYWRIGHT_EXIT: "37" });
  assert.equal(failedTests.status, 37, "Playwright failure must fail the job");
  assert.equal(observations().at(-1).command, "docker"); noLeak(failedTests);
  const diagnosticFile = path.join(fixture, "ci-receipts/e2e-local-diagnostic.json");
  let diagnostic = JSON.parse(readFileSync(diagnosticFile, "utf8"));
  assert.equal(diagnostic.failure.stage, "playwright"); assert.equal(diagnostic.failure.exitCode, 37); assert.equal(diagnostic.cleanup, true);
  const earlyExit = run("bash", [shell], { FIXTURE_EARLY_EXIT: "true" });
  assert.equal(earlyExit.status, 1);
  diagnostic = JSON.parse(readFileSync(diagnosticFile, "utf8"));
  assert.equal(diagnostic.failure.stage, "postgres-readiness"); assert.equal(diagnostic.ownedContainerState[0].state.exitCode, 17);
  assert.equal(run("bash", [shell], { FIXTURE_CLEANUP_EXIT: "9" }).status, 1);
  diagnostic = JSON.parse(readFileSync(diagnosticFile, "utf8"));
  assert.equal(diagnostic.cleanup, false); assert.equal(diagnostic.passed, false);

  for (const failure of ["FIXTURE_UNIX_ONLY", "FIXTURE_TCP_FINAL_DOWN"]) {
    rmSync(calls, { force: true });
    assert.equal(run("bash", [shell], { [failure]: "true" }).status, 1, "A temporary Unix-only server must never authorize the workload.");
    diagnostic = JSON.parse(readFileSync(diagnosticFile, "utf8"));
    assert.equal(diagnostic.failure.stage, "postgres-readiness");
    assert.ok(!observations().some(step => step.command === "prepare-postgrest.sh"), "Unavailable TCP must fail before bootstrap.");
  }
  for (const failure of ["FIXTURE_VOLUME_LEAK", "FIXTURE_VOLUME_QUERY_UNAVAILABLE", "FIXTURE_MOUNTS_UNAVAILABLE", "FIXTURE_FOREIGN_OWNER"]) {
    rmSync(calls, { force: true });
    assert.equal(run("bash", [shell], { [failure]: "true" }).status, 1, "Unproved anonymous-volume cleanup must fail.");
    diagnostic = JSON.parse(readFileSync(diagnosticFile, "utf8"));
    assert.equal(diagnostic.cleanup, false); assert.equal(diagnostic.passed, false);
    assert.equal(JSON.parse(readFileSync(dockerState, "utf8")).foreignVolume, true);
    if(failure === "FIXTURE_FOREIGN_OWNER") assert.ok(!observations().some(step => step.command === "docker" && step.args[0] === "rm"));
  }

  for (const phase of ["baseline", "final"]) {
    assert.notEqual(run("bash", [shell], { FIXTURE_RESOURCE_FAILURE: phase }).status, 0, `Missing ${phase} resource proof must fail E2E.`);
    diagnostic = JSON.parse(readFileSync(diagnosticFile, "utf8"));
    assert.equal(diagnostic.passed, false); assert.equal(diagnostic.failure.stage, `resource-${phase}`);
  }
  // A hosted runner is a single-use VM with no shared cgroup, so only there is the proof not
  // taken. A job that also claims GitLab, or misspells the flag, is still measured.
  for (const phase of ["baseline", "final"]) {
    assert.equal(run("bash", [shell], { FIXTURE_RESOURCE_FAILURE: phase, GITLAB_CI: undefined, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }).status, 0, `A hosted runner must not need the ${phase} resource proof.`);
    for (const host of [{ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }, { GITLAB_CI: undefined },
      { GITLAB_CI: undefined, GITHUB_ACTIONS: "1", RUNNER_ENVIRONMENT: "github-hosted" }, { GITLAB_CI: undefined, GITHUB_ACTIONS: "true" },
      { GITLAB_CI: undefined, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }]) {
      assert.notEqual(run("bash", [shell], { FIXTURE_RESOURCE_FAILURE: phase, ...host }).status, 0, `Only a GitHub-hosted job may skip the ${phase} resource proof.`);
    }
  }
  for (const alias of ["DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY", "DOCKER_AUTH_CONFIG", "DOCKER_API_VERSION"]) {
    rmSync(calls, { force: true });
    assert.equal(run("bash", [shell], { [alias]: "" }).status, 1);
    const steps = observations();
    assert.ok(steps.length >= 1 && steps.every(step => step.command === "verify-revision.sh"),
      "Ambient Docker aliases must fail before any service access.");
  }
  assert.equal(run("bash", [shell], { DOCKER_HOST: "tcp://foreign:2375" }).status, 1);

  const productionShell = readFileSync(path.join(fixture, shell), "utf8");
  writeFileSync(path.join(fixture, shell), productionShell.replaceAll('pg_isready -h 127.0.0.1 -p 5432 -U postgres', 'pg_isready -U postgres'));
  assert.throws(() => assert.equal(run("bash", [shell], { FIXTURE_UNIX_ONLY: "true" }).status, 1), /Expected values to be strictly equal/, "Reverting TCP readiness must break the unchanged Unix-only control.");
  writeFileSync(path.join(fixture, shell), productionShell.replace('docker rm -f --volumes "$container"', 'docker rm -f "$container"'));
  assert.throws(() => assert.equal(run("bash", [shell]).status, 0), /Expected values to be strictly equal/, "Reverting anonymous-volume removal must break the unchanged successful-cleanup control.");
  assert.equal(JSON.parse(readFileSync(dockerState, "utf8")).volume, true, "The removal reversion must reproduce the orphan.");
  writeFileSync(path.join(fixture, shell), productionShell.replace('[[ -z "$remaining" ]] || failed=1', 'true'));
  assert.throws(() => assert.notEqual(run("bash", [shell], { FIXTURE_VOLUME_LEAK: "true" }).status, 0), /Expected "actual" to be strictly unequal/, "Reverting the retained-volume check must break the unchanged cleanup-failure control.");
  for (const phase of ["baseline", "final"]) {
    const changed = productionShell.replace(`ci/gitlab/e2e-resource-bounds.sh ${phase}`, "true");
    assert.notEqual(changed, productionShell);
    writeFileSync(path.join(fixture, shell), changed);
    assert.equal(run("bash", [shell], { FIXTURE_RESOURCE_FAILURE: phase }).status, 0, `Removing the production ${phase} gate must reproduce false acceptance.`);
  }
  writeFileSync(path.join(fixture, shell), productionShell.replace('node ci/gitlab/runtime-evidence.mjs finish "$result" "$exit_signal" "$container" || failed=1', 'true'));
  assert.equal(run("bash", [shell], { FIXTURE_PLAYWRIGHT_EXIT: "37" }).status, 37);
  assert.equal(JSON.parse(readFileSync(diagnosticFile, "utf8")).failure, null, "Removing final failure capture must reproduce the missing evidence.");
  writeFileSync(path.join(fixture, shell), productionShell);
  writeFileSync(path.join(fixture, shell), productionShell.replace('GITHUB_APP_PRIVATE_KEY="$(node ci/gitlab/e2e-github-key.mjs)"', 'GITHUB_APP_PRIVATE_KEY="ci-placeholder-private-key"'));
  assert.throws(() => rejectedBeforeServices({ ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64: undefined }), /unsafe credential must fail/);
  assert.ok(observations().some(step => step.command === "docker"), "disabled consumer must expose the service-start regression");
  writeFileSync(path.join(fixture, shell), productionShell);
  const productionHelper = readFileSync(path.join(fixture, helper), "utf8");
  writeFileSync(path.join(fixture, helper), productionHelper.replace('process.env.CI_ENVIRONMENT_NAME !== "local-e2e"', "false"));
  assert.throws(() => rejectedBeforeServices({ CI_ENVIRONMENT_NAME: "production" }), /unsafe credential must fail/);
  writeFileSync(path.join(fixture, helper), productionHelper);
  const parserFile = path.join(fixture, "ci/gitlab/owned-isolation-config.mjs");
  const productionParser = readFileSync(parserFile, "utf8");
  writeFileSync(parserFile, productionParser.replace("createPrivateKey(env.GITHUB_APP_PRIVATE_KEY);", "void env.GITHUB_APP_PRIVATE_KEY;"));
  assert.throws(() => rejectedBeforeServices(invalid.find(([name]) => name === "fake-pem")[1]), /unsafe credential must fail/);
  writeFileSync(parserFile, productionParser);

  const ci = JSON.parse(spawnSync("ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: true))", path.join(root, ".gitlab-ci.yml")], { encoding: "utf8" }).stdout);
  assert.deepEqual(ci.e2e_local.environment, { name: "local-e2e" });
  assert.ok(!Object.hasOwn(ci.e2e_local.variables, "GITHUB_APP_PRIVATE_KEY"));
  assert.deepEqual(ci.e2e_local.script, [shell]);
  for (const name of ["database_isolation", "e2e_local"]) {
    const rules = ci[name].rules;
    assert.ok(rules.every(rule => !rule.if?.includes('"merge_request_event"')), `${name} must never admit source-controlled MR code with protected credentials`);
    assert.ok(rules.filter(rule => rule.if).length > 0, `${name} must retain protected push execution`);
    assert.ok(rules.filter(rule => rule.if).every(rule => rule.if.includes('$CI_COMMIT_REF_PROTECTED == "true"')),
      `${name} must require a GitLab-protected ref for every secret-bearing rule`);
  }
  assert.ok(ci.gitlab_migration_validation.script.includes("node ci/gitlab/test-e2e-github-key.mjs"));
  console.log(`OK: 3 private-PEM formats; ${invalid.length} unsafe inputs rejected before services; ${steps.length} retained E2E steps; TCP-only readiness and anonymous-volume cleanup; no credential traces; early-exit/test-failure/cleanup and resource evidence; 9 production guard-removal falsifiers.`);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
