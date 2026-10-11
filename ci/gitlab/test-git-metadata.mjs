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
  const helper = path.join(root, "ci/gitlab/assert-git-metadata.sh");
  good("bash", [helper], { ...clean, GIT_DEPTH: "0", GIT_STRATEGY: "fetch" }, root);
  const sentinel = path.join(temp, "unexpected-consumer");
  for (const command of ["git", "curl", "glab", "pnpm", "corepack", "gitleaks", "apt-get"])
    writeFileSync(path.join(bin, command), `#!/bin/sh\nprintf reached > '${sentinel}'\nexit 91\n`, { mode: 0o755 });
  const shell = readdirSync(path.join(root, "ci/gitlab")).filter(name => name.endsWith(".sh") && !name.startsWith("test-"));
  const consumers = shell.map(name => ["bash", [path.join(root, "ci/gitlab", name)]]);
  consumers.push([process.execPath, [path.join(root, "ci/gitlab/verify-gitleaks-exceptions.mjs")]]);
  consumers.push([process.execPath, ["--input-type=module", "-e",
    `import {comparisonBase} from ${JSON.stringify(pathToFileURL(path.join(root, "scripts/lib/ci-comparison-base.ts")).href)}; comparisonBase("POLICY_SNAPSHOT_BASE_REF", ${JSON.stringify(root)});`]]);
  for (const name of names) for (const value of ["", "private-metadata-override-value"]) {
    for (const [command, args] of consumers) {
      const result = run(command, args, { ...clean, GITLAB_CI: "true", PATH: `${bin}:${clean.PATH}`, [name]: value });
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
    setupForks++;
  }
  good("git", ["init", "-b", "trunk"]);
  good("git", ["config", "user.name", "Metadata fixture"]);
  good("git", ["config", "user.email", "metadata@example.invalid"]);
  good("git", ["add", "."]); good("git", ["commit", "-qm", "Base"]);
  const base = good("git", ["rev-parse", "HEAD"]);
  writeFileSync(path.join(repo, "source.ts"), "export const changed = true;\n");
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
  assert.equal(result.status, 0, "disabled guard must reproduce the original silent audit bypass");
  writeFileSync(fixtureGuard, guarded);
  const nativeRef = `refs/replace/${head}`;
  good("git", ["update-ref", nativeRef, replacement]);
  result = run("bash", gate, env);
  assert.equal(result.status, 1); assert.match(result.stderr, /native Git replacement metadata is forbidden/);
  writeFileSync(fixtureGuard, "#!/usr/bin/env bash\nset -euo pipefail\n");
  result = run("bash", gate, env);
  assert.equal(result.status, 0, "disabled guard must reproduce native replacement audit bypass without overrides");
  writeFileSync(fixtureGuard, guarded);
  good("git", ["update-ref", "-d", nativeRef]);
  const grafts = path.join(repo, ".git/info/grafts");
  writeFileSync(grafts, `${head}\n`);
  result = run("bash", gate, env);
  assert.equal(result.status, 1); assert.match(result.stderr, /native Git graft metadata is forbidden/);
  rmSync(grafts);
  const hash = good("bash", ["ci/gitlab/audit-diff-hash.sh"], env);
  writeFileSync(notes, JSON.stringify(["d091-audit:v1", "prepr-audit:v1"].map((prefix, id) => ({ id, body: `<!-- ${prefix} diff:${hash} head:${head} -->\nFixture review.` }))));
  good("bash", gate, env);
  good("bash", ["ci/gitlab/verify-revision.sh", head], env);
  const proof = { checks, metadata_names: names, direct_consumers: consumers.length, effective_setup_forks: setupForks,
    real_audit_cases: { normal_missing_notes: 1, replacement_missing_notes: 1, disabled_guard_replacement: 0, native_replacement_missing_notes: 1, disabled_guard_native_replacement: 0, native_graft_rejected: 1, exact_notes: 0 },
    synthetic_heads: { base, head, replacement }, network_requests: 0 };
  if (process.env.ATC_GIT_METADATA_PROOF) writeFileSync(process.env.ATC_GIT_METADATA_PROOF, JSON.stringify(proof, null, 2) + "\n");
  console.log(`OK: ${checks} metadata checks, ${consumers.length} direct consumers, ${setupForks} setup forks; real replacement-tree audit bypass fails and guard reversion reproduces it.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
