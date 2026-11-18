#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-git-metadata-"));
const repo = path.join(temp, "repo"), bin = path.join(temp, "bin");
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
const names = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_NAMESPACE", "GIT_REPLACE_REF_BASE", "GIT_NO_REPLACE_OBJECTS", "GIT_SHALLOW_FILE",
  "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG", "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_37", "GIT_CONFIG_VALUE_37"];
let checks = 0;
function run(command, args, env = clean, cwd = repo) {
  return spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 20_000 });
}
function good(command, args, env = clean, cwd = repo) {
  const result = run(command, args, env, cwd);
  assert.equal(result.status, 0, result.stderr);
  checks++;
  return result.stdout.trim();
}
try {
  mkdirSync(repo); mkdirSync(bin);
  writeFileSync(path.join(temp, "package.json"), '{"type":"commonjs"}\n');
  cpSync(path.join(root, "ci"), path.join(repo, "ci"), { recursive: true });
  // audit_marker_gate also runs check-protected-paths.sh, which fails closed without the list (#632).
  mkdirSync(path.join(repo, ".gitlab"));
  writeFileSync(path.join(repo, ".gitlab/CODEOWNERS"), "/.gitlab/CODEOWNERS @owner\n");
  const helper = path.join(root, "ci/gitlab/assert-git-metadata.sh");
  good("bash", [helper], { ...clean, GIT_DEPTH: "0", GIT_STRATEGY: "fetch" }, root);
  const sentinel = path.join(temp, "unexpected-consumer");
  for (const command of ["git", "curl", "glab", "pnpm", "corepack", "gitleaks", "apt-get"])
    writeFileSync(path.join(bin, command), `#!/bin/sh\nprintf reached > '${sentinel}'\nexit 91\n`, { mode: 0o755 });
  const shell = readdirSync(path.join(root, "ci/gitlab")).filter(name => name.endsWith(".sh") && !name.startsWith("test-") && name !== "assert-protected-integration-ref.sh");
  const consumers = shell.map(name => ["bash", [path.join(root, "ci/gitlab", name)]]);
  consumers.push([process.execPath, [path.join(root, "ci/gitlab/verify-gitleaks-exceptions.mjs")]]);
  consumers.push([process.execPath, ["--input-type=module", "-e",
    `import {comparisonBase} from ${JSON.stringify(pathToFileURL(path.join(root, "scripts/lib/ci-comparison-base.ts")).href)}; comparisonBase("POLICY_SNAPSHOT_BASE_REF", ${JSON.stringify(root)});`]]);
  for (const name of names) for (const value of ["", "private-metadata-override-value"]) {
    for (const [command, args] of consumers) {
      const nightly = args.some(argument => argument.endsWith("nightly-tests.sh"));
      const result = run(command, args, { ...clean, GITLAB_CI: "true",
        CI_PIPELINE_SOURCE: nightly ? "schedule" : "push", ...(nightly ? { ATC_SCHEDULE_KIND: "nightly" } : {}),
        CI_COMMIT_BRANCH: "trunk", CI_DEFAULT_BRANCH: "trunk", CI_COMMIT_REF_PROTECTED: "true",
        PATH: `${bin}:${clean.PATH}`, [name]: value });
      assert.notEqual(result.status, 0, `${args[0]} accepted ${name}`);
      assert.match(result.stderr, /inherited Git metadata override is forbidden/);
      assert.ok(!result.stderr.includes("private-metadata-override-value"), "override value leaked");
      assert.ok(!existsSync(sentinel), `${args[0]} reached a consumer before refusal`);
      checks++;
    }
  }
  const yaml = JSON.parse(good("ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: true))", path.join(root, ".gitlab-ci.yml")]));
  let setupForks = 0;
  for (const [name, job] of Object.entries(yaml)) if (job?.before_script) {
    assert.equal(job.before_script[0], "ci/gitlab/assert-git-metadata.sh", `${name} setup bypass`);
    if (name !== "audit_marker_gate" && !name.startsWith("dependency_controls_") && name !== "dependency_ignore_signal_blocked") {
      assert.equal(job.before_script[1], 'ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"', `${name} exact-source setup bypass`);
    }
    setupForks++;
  }
  assert.equal(yaml.default.before_script[1], 'ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"', "default setup source guard bypass");
  assert.ok(yaml.default.before_script.includes("ci/gitlab/bootstrap.sh"), "default setup bootstrap bypass");
  good("git", ["init", "-b", "trunk"]);
  good("git", ["config", "user.name", "Metadata fixture"]);
  good("git", ["config", "user.email", "metadata@example.invalid"]);
  good("git", ["add", "."]); good("git", ["commit", "-qm", "Base"]);
  const base = good("git", ["rev-parse", "HEAD"]);
  writeFileSync(path.join(repo, "source.ts"), "export const changed = true;\n");
  mkdirSync(path.join(repo, "nested"));
  writeFileSync(path.join(repo, "nested/guarded.ts"), "export const nested = true;\n");
  good("git", ["add", "."]); good("git", ["commit", "-qm", "Source change"]);
  const head = good("git", ["rev-parse", "HEAD"]);
  const replacement = good("git", ["commit-tree", `${base}^{tree}`, "-p", base, "-m", "Concealed source change"]);
  good("git", ["update-ref", `refs/metadata-fixture/${head}`, replacement]);
  const notes = path.join(temp, "notes.json");
  writeFileSync(notes, "[]");
  writeFileSync(path.join(bin, "curl"), `#!${process.execPath}\nconst fs=require('node:fs'); const args=process.argv.slice(2); process.stdout.write(args.some(a=>a.includes('/notes?')) ? fs.readFileSync(${JSON.stringify(notes)},'utf8') : JSON.stringify({sha:${JSON.stringify(head)},diff_refs:{base_sha:${JSON.stringify(base)}}}));\n`, { mode: 0o755 });
  // Keep real Git for the actual consumer; only the provider response is local.
  rmSync(path.join(bin, "git"));
  const env = { ...clean, PATH: `${bin}:${clean.PATH}`, CI_API_V4_URL: "https://gitlab.invalid/api/v4",
    CI_PROJECT_ID: "1", CI_MERGE_REQUEST_IID: "1", CI_JOB_TOKEN: "fixture", CI_COMMIT_SHA: head,
    CI_MERGE_REQUEST_DIFF_BASE_SHA: base };
  const gate = ["ci/gitlab/verify-audit-markers.sh"];
  let result = run("bash", gate, env);
  assert.equal(result.status, 1); assert.match(result.stderr, /missing exact-diff\/head/);
  const redirected = { ...env, GIT_REPLACE_REF_BASE: "refs/metadata-fixture/" };
  result = run("bash", gate, redirected);
  assert.equal(result.status, 1); assert.match(result.stderr, /metadata override/);
  const fixtureGuard = path.join(repo, "ci/gitlab/assert-git-metadata.sh"), guarded = readFileSync(fixtureGuard);
  writeFileSync(fixtureGuard, "#!/usr/bin/env bash\nset -euo pipefail\n");
  result = run("bash", gate, redirected);
  // Disabling the guard still reproduces the bypass this test exists for: the gate sees the
  // concealed (empty) diff instead of the real source change. Since D-395 that no longer
  // exits 0 silently — an empty path list fails closed and demands BOTH markers — so the
  // bypass now costs the attacker the audits rather than skipping them.
  assert.equal(result.status, 1, "disabled guard must still reproduce the audit bypass");
  assert.match(result.stderr, /missing exact-diff\/head GitLab MR audits: d091-audit:v1, prepr-audit:v1$/m,
    "a concealed empty diff must fail closed on BOTH markers, never downgrade to a doc-only audit");
  writeFileSync(fixtureGuard, guarded);
  const nativeRef = `refs/replace/${head}`;
  good("git", ["update-ref", nativeRef, replacement]);
  result = run("bash", gate, env);
  assert.equal(result.status, 1); assert.match(result.stderr, /native Git replacement metadata is forbidden/);
  writeFileSync(fixtureGuard, "#!/usr/bin/env bash\nset -euo pipefail\n");
  result = run("bash", gate, env);
  // Same as the redirected case above: the concealed empty diff fails closed on both markers.
  assert.equal(result.status, 1, "disabled guard must still reproduce the native replacement audit bypass");
  assert.match(result.stderr, /missing exact-diff\/head GitLab MR audits: d091-audit:v1, prepr-audit:v1$/m,
    "native replacement must fail closed on BOTH markers");
  writeFileSync(fixtureGuard, guarded);
  good("git", ["update-ref", "-d", nativeRef]);
  const grafts = path.join(repo, ".git/info/grafts");
  writeFileSync(grafts, `${head}\n`);
  result = run("bash", gate, env);
  assert.equal(result.status, 1); assert.match(result.stderr, /native Git graft metadata is forbidden/);
  rmSync(grafts);
  const hash = good("bash", ["ci/gitlab/audit-diff-hash.sh"], env);
  writeFileSync(notes, JSON.stringify(["d091-audit:v1", "prepr-audit:v1"].map((prefix, id) => ({ id, created_at: "2026-11-16T00:00:00.000Z", updated_at: "2026-11-16T00:00:00.000Z", body: `<!-- ${prefix} diff:${hash} head:${head} must-fix:0 -->\nFixture review.\n\n**Status**: clean` }))));
  good("bash", gate, env);
  good("bash", ["ci/gitlab/verify-revision.sh", head], env);

  // Assume-unchanged hides a dirty tracked file from ordinary status. Every
  // source-consuming entry point must refuse it before invoking external work.
  const source = path.join(repo, "source.ts"), committedSource = readFileSync(source);
  good("git", ["update-index", "--assume-unchanged", "source.ts"]);
  writeFileSync(source, "export const changed = false;\n");
  assert.equal(good("git", ["rev-parse", "HEAD"]), head, "dirty source must leave HEAD unchanged");
  const dirtyEnv = { ...env, GITLAB_CI: "true", CI_PIPELINE_SOURCE: "push", CI_COMMIT_BRANCH: "trunk",
    CI_DEFAULT_BRANCH: "trunk", CI_COMMIT_REF_PROTECTED: "true", CI_COMMIT_SHA: head };
  const dirtyConsumers = [
    "ci/gitlab/verify-revision.sh", "ci/gitlab/deploy-staging.sh", "ci/gitlab/deploy-production.sh",
    "ci/gitlab/deploy-rag-beta.sh", "ci/gitlab/database-isolation.sh", "ci/gitlab/nightly-tests.sh",
    "ci/gitlab/e2e-local.sh", "ci/gitlab/test-drift.sh", "ci/gitlab/prod-drift.sh",
    "ci/gitlab/inngest-sync.sh", "ci/gitlab/create-release-branch.sh", "ci/gitlab/release-merge-back.sh", "ci/gitlab/prepare-test-db.sh",
  ];
  for (const consumer of ["ci/gitlab/database-isolation.sh", "ci/gitlab/e2e-local.sh", "ci/gitlab/nightly-tests.sh"]) {
    rmSync(sentinel, { force: true });
    const untrusted = run("bash", [consumer], { ...dirtyEnv, CI_PIPELINE_SOURCE: consumer.endsWith("nightly-tests.sh") ? "schedule" : "merge_request_event",
      CI_COMMIT_REF_PROTECTED: "false", ATC_SCHEDULE_KIND: "nightly" });
    assert.notEqual(untrusted.status, 0, `${consumer} accepted secret-bearing unprotected source`);
    assert.match(untrusted.stderr, /protected ref/);
    assert.ok(!existsSync(sentinel), `${consumer} started a consumer before rejecting an unprotected ref`);
    checks++;
  }
  for (const consumer of dirtyConsumers) {
    rmSync(sentinel, { force: true });
    const consumerEnv = consumer.endsWith("nightly-tests.sh") ? { ...dirtyEnv, CI_PIPELINE_SOURCE: "schedule", ATC_SCHEDULE_KIND: "nightly" } : dirtyEnv;
    const result = run("bash", [consumer], consumerEnv);
    assert.notEqual(result.status, 0, `${consumer} accepted dirty tracked bytes at unchanged HEAD`);
    assert.match(result.stderr, /source mismatch: checkout bytes differ from the expected revision/);
    assert.ok(!existsSync(sentinel), `${consumer} ran an external command before refusing dirty source`);
    checks++;
  }
  const nestedSource = path.join(repo, "nested/guarded.ts"), committedNestedSource = readFileSync(nestedSource);
  good("git", ["update-index", "--assume-unchanged", "nested/guarded.ts"]);
  writeFileSync(nestedSource, "export const nested = false;\n");
  for (const consumer of dirtyConsumers) {
    rmSync(sentinel, { force: true });
    const consumerEnv = consumer.endsWith("nightly-tests.sh") ? { ...dirtyEnv, CI_PIPELINE_SOURCE: "schedule", ATC_SCHEDULE_KIND: "nightly" } : dirtyEnv;
    const result = run("bash", [consumer], consumerEnv);
    assert.notEqual(result.status, 0, `${consumer} accepted nested dirty tracked bytes at unchanged HEAD`);
    assert.match(result.stderr, /source mismatch: checkout bytes differ from the expected revision/);
    assert.ok(!existsSync(sentinel), `${consumer} ran an external command before refusing nested dirty source`);
    checks++;
  }
  writeFileSync(nestedSource, committedNestedSource);
  good("git", ["update-index", "--no-assume-unchanged", "nested/guarded.ts"]);

  // Nonignored untracked application/config inputs are also executable source.
  writeFileSync(path.join(repo, "untracked-app-override.mjs"), "export default true;\n");
  assert.equal(run("git", ["check-ignore", "untracked-app-override.mjs"]).status, 1, "fixture input must be nonignored");
  for (const consumer of dirtyConsumers) {
    rmSync(sentinel, { force: true });
    const consumerEnv = consumer.endsWith("nightly-tests.sh") ? { ...dirtyEnv, CI_PIPELINE_SOURCE: "schedule", ATC_SCHEDULE_KIND: "nightly" } : dirtyEnv;
    const result = run("bash", [consumer], consumerEnv);
    assert.notEqual(result.status, 0, `${consumer} accepted a nonignored untracked source input`);
    assert.match(result.stderr, /source mismatch: checkout bytes differ from the expected revision/);
    assert.ok(!existsSync(sentinel), `${consumer} ran an external command before refusing untracked source`);
    checks++;
  }
  rmSync(path.join(repo, "untracked-app-override.mjs"));

  // Revert only the production verifier in the fixture. The same dirty source
  // must then pass the HEAD-only guard and reach the first downstream command.
  const revisionGuard = path.join(repo, "ci/gitlab/verify-revision.sh");
  const protectedGuard = readFileSync(revisionGuard);
  writeFileSync(revisionGuard, `#!/usr/bin/env bash\nset -euo pipefail\nbash "$(dirname "${"${BASH_SOURCE[0]}"}")/assert-git-metadata.sh"\nexpected=\${1:-\${CI_COMMIT_SHA:-}}\nactual=$(git rev-parse HEAD)\n[[ "\$actual" == "\$expected" ]] || exit 1\nprintf '%s\\n' "\$actual"\n`);
  rmSync(sentinel, { force: true });
  const reverted = run("bash", ["ci/gitlab/nightly-tests.sh"], { ...dirtyEnv, CI_PIPELINE_SOURCE: "schedule",
    ATC_SCHEDULE_KIND: "nightly", ATC_SUPABASE_CLI_VERSION: "2.65.0" });
  assert.notEqual(reverted.status, 0, "nightly should still report the sentinel command's failure");
  assert.match(reverted.stderr, /nightly execution contains failed or unassessed stages/);
  assert.equal(readFileSync(sentinel, "utf8"), "reached");
  checks++;
  rmSync(path.join(repo, "ci-receipts"), { recursive: true, force: true });
  writeFileSync(revisionGuard, protectedGuard);
  writeFileSync(source, committedSource);
  good("git", ["update-index", "--no-assume-unchanged", "source.ts"]);
  good("bash", ["ci/gitlab/verify-revision.sh", head], env);

  // Install hooks run before the ordinary job command. A nested tracked-byte
  // mutation hidden from Git's stat cache must be caught by bootstrap's second
  // exact-source check, before a representative standard consumer can run.
  const bootstrap = path.join(repo, "ci/gitlab/bootstrap.sh"), bootstrapSource = readFileSync(bootstrap, "utf8");
  const expectedNode = JSON.stringify(process.execPath);
  writeFileSync(path.join(bin, "node"), `#!/bin/sh\nif [ "$1" = "-p" ]; then printf '24\\n'; else exec ${expectedNode} "$@"; fi\n`, { mode: 0o755 });
  writeFileSync(path.join(bin, "corepack"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '11.1.3\\n'; elif [ "$1" = "install" ]; then printf 'export const nested = false;\\n' > nested/guarded.ts; git update-index --assume-unchanged nested/guarded.ts; elif [ "$1" = "run" ] && [ "$2" = "typecheck" ]; then printf reached > '${sentinel}'; fi\n`, { mode: 0o755 });
  const bootstrapEnv = { ...clean, CI: "true", CI_COMMIT_SHA: head, CI_JOB_NAME: "typecheck", CI_PROJECT_DIR: repo,
    PATH: `${bin}:${clean.PATH}` };
  rmSync(sentinel, { force: true });
  const mutatedInstall = run("bash", ["ci/gitlab/bootstrap.sh"], bootstrapEnv);
  assert.notEqual(mutatedInstall.status, 0, "bootstrap must reject an install hook that changes nested tracked source");
  assert.match(mutatedInstall.stderr, /source mismatch: checkout bytes differ from the expected revision/);
  assert.ok(!existsSync(sentinel), "standard consumer must not run after install mutated tracked source");
  checks++;
  const postInstallGuard = `\n# Install hooks execute repository-controlled code and can change tracked bytes.\n# Rebind every standard job to its expected source again before its check runs.\nif [[ "\${CI:-}" == "true" || -n "\${CI_COMMIT_SHA:-}" ]]; then\n  ci/gitlab/verify-revision.sh "\${CI_COMMIT_SHA:-}"\nfi\n`;
  assert.ok(bootstrapSource.includes(postInstallGuard), "bootstrap post-install guard fixture must match production");
  writeFileSync(bootstrap, bootstrapSource.replace(postInstallGuard, "\n"));
  writeFileSync(nestedSource, committedNestedSource);
  good("git", ["update-index", "--no-assume-unchanged", "nested/guarded.ts"]);
  rmSync(sentinel, { force: true });
  const revertedBootstrap = run("bash", ["ci/gitlab/bootstrap.sh"], bootstrapEnv);
  assert.equal(revertedBootstrap.status, 0, "removing the post-install source guard must reproduce acceptance of altered source");
  run("pnpm", ["run", "typecheck"], bootstrapEnv);
  assert.equal(readFileSync(sentinel, "utf8"), "reached", "without the guard the normal consumer can run on changed source");
  checks++;

  const proof = { checks, metadata_names: names, direct_consumers: consumers.length, effective_setup_forks: setupForks,
    dirty_source_consumers: dirtyConsumers,
    real_audit_cases: { normal_missing_notes: 1, replacement_missing_notes: 1, disabled_guard_replacement: 0, native_replacement_missing_notes: 1, disabled_guard_native_replacement: 0, native_graft_rejected: 1, exact_notes: 0,
    dirty_tracked_bytes_rejected_at_unchanged_head: dirtyConsumers.length,
    nested_dirty_tracked_bytes_rejected_at_unchanged_head: dirtyConsumers.length,
    nonignored_untracked_inputs_rejected: dirtyConsumers.length, external_commands_before_refusal: 0,
    production_source_guard_reversion: 1, bootstrap_install_mutation_rejected: 1,
    bootstrap_post_install_guard_reversion_reaches_consumer: 1 },
    synthetic_heads: { base, head, replacement }, network_requests: 0 };
  if (process.env.ATC_GIT_METADATA_PROOF) writeFileSync(process.env.ATC_GIT_METADATA_PROOF, JSON.stringify(proof, null, 2) + "\n");
  console.log(`OK: ${checks} metadata checks, ${consumers.length} direct consumers, ${setupForks} setup forks; real replacement-tree audit bypass fails and guard reversion reproduces it.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
