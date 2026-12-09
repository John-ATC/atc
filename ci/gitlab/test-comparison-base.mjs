#!/usr/bin/env node
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const consumers = process.argv.includes("--consumers");
const temp = mkdtempSync(path.join(tmpdir(), "atc-comparison-base-"));
const repo = path.join(temp, "repo");
const origin = path.join(temp, "origin.git");
mkdirSync(repo);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CI_|ATC_COMPARISON_|POLICY_SNAPSHOT_BASE_REF|MIGRATION_COLLISION_BASE_REF|MEMORY_COLLISION_BASE_REF|MIGRATION_LEDGER_BASE_REF|SUPABASE_|GITLAB_CI|GITHUB_ACTIONS)/.test(key)));
env.GITLAB_CI = "true";
env.CI_PIPELINE_SOURCE = "merge_request_event";
env.CI_DEFAULT_BRANCH = "trunk";
env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME = "release/1.2.3";
env.CI_PROJECT_ID = "91";
env.CI_MERGE_REQUEST_PROJECT_ID = "91";
env.CI_JOB_NAME = "guards_build";
let checks = 0;
function run(command, args, extra = {}, ok = true) {
  const result = spawnSync(command, args, { cwd: repo, env: { ...env, ...extra }, encoding: "utf8", timeout: 20_000 });
  assert.equal(result.status === 0, ok, `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  checks++;
  return result;
}
function put(file, content) {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
}
try {
  run("git", ["init", "-b", "trunk"]);
  run("git", ["config", "user.email", "comparison@example.invalid"]);
  run("git", ["config", "user.name", "Comparison fixture"]);
  put("MEMORY.md", "## D-001\nBase\n");
  put("MEMORY-INDEX.md", "- D-001 — Base\n");
  put("apps/main/supabase/migrations/20260101000000_base.sql", "SELECT 1;\n");
  put("apps/rag/supabase/migrations/0001_base.sql", "SELECT 1;\n");
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Base"]);
  const common = run("git", ["rev-parse", "HEAD"]).stdout.trim();
  run("git", ["checkout", "-qb", "release/1.2.3"]);
  put("MEMORY.md", "## D-002\nRelease decision\n## D-001\nBase\n");
  put("apps/main/supabase/migrations/20261011000000_release.sql", "SELECT 2;\n");
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Release target owns version"]);
  const release = run("git", ["rev-parse", "HEAD"]).stdout.trim();
  run("git", ["clone", "--bare", repo, origin]);
  run("git", ["remote", "add", "origin", origin]);
  run("git", ["checkout", "-qb", "feature/work", common]);
  put("MEMORY.md", "## D-002\nBranch decision\n## D-001\nBase\n");
  put("MEMORY-INDEX.md", "- D-002 — Branch\n- D-001 — Base\n");
  put("apps/main/supabase/migrations/20261011000000_feature.sql", "CREATE POLICY branch ON public.items USING (true);\n");
  run("git", ["add", "."]); run("git", ["commit", "-qm", "Branch independently owns version"]);
  run("git", ["show-ref", "--verify", "refs/remotes/origin/dev"], {}, false);
  mkdirSync(path.join(repo, "ci/gitlab"), { recursive: true });
  for (const file of ["assert-git-metadata.sh", "comparison-base.sh", "require-vars.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(repo, "ci/gitlab", file));
  // verify-revision.sh checks checkout bytes against origin — meaningless in this fixture repo; covered by test-git-metadata.mjs
  for (const file of ["install-tools.sh", "bootstrap.sh", "verify-revision.sh"]) {
    writeFileSync(path.join(repo, "ci/gitlab", file), "#!/usr/bin/env bash\nset -euo pipefail\n", { mode: 0o755 });
  }
  const pipeline = spawnSync("ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0]), aliases: true))", path.join(root, ".gitlab-ci.yml")], { encoding: "utf8" });
  assert.equal(pipeline.status, 0, pipeline.stderr);
  const before = JSON.parse(pipeline.stdout).default.before_script.join("\n");
  const probe = `node -e 'const a=require("node:assert/strict"); for(const k of ["POLICY_SNAPSHOT_BASE_REF","MIGRATION_COLLISION_BASE_REF","MEMORY_COLLISION_BASE_REF","MIGRATION_LEDGER_BASE_REF"]) a.equal(process.env[k],process.env.EXPECTED_BASE); a.equal(process.env.ATC_COMPARISON_BASE_BRANCH,process.env.EXPECTED_BRANCH)'`;
  run("bash", ["-ec", `${before}\n${probe}`], { EXPECTED_BASE: release, EXPECTED_BRANCH: "release/1.2.3" });
  run("git", ["show-ref", "--verify", "refs/remotes/origin/dev"], {}, false);
  run("bash", ["-ec", `${before}\n${probe}`], { CI_PIPELINE_SOURCE: "push", CI_COMMIT_BRANCH: "trunk", EXPECTED_BASE: common, EXPECTED_BRANCH: "trunk" });
  for (const source of ["push", "schedule", "web"]) {
    run("bash", ["-ec", `${before}\n${probe}`], { CI_PIPELINE_SOURCE: source, CI_COMMIT_BRANCH: "release/1.2.3", EXPECTED_BASE: common, EXPECTED_BRANCH: "trunk" });
  }
  for (const extra of [
    { CI_MERGE_REQUEST_TARGET_BRANCH_NAME: "" }, { CI_DEFAULT_BRANCH: "" },
    { CI_PROJECT_ID: "" }, { CI_MERGE_REQUEST_PROJECT_ID: "92" },
    { CI_MERGE_REQUEST_TARGET_BRANCH_NAME: "../bad" }, { CI_MERGE_REQUEST_TARGET_BRANCH_NAME: "release/missing" },
    { POLICY_SNAPSHOT_BASE_REF: common },
  ]) run("bash", ["-ec", before], extra, false);
  run("bash", ["ci/gitlab/comparison-base.sh"], {}, false);
  run("git", ["remote", "set-url", "origin", path.join(temp, "missing.git")]);
  run("bash", ["-ec", before], {}, false);
  run("git", ["remote", "set-url", "origin", origin]);

  if (consumers) {
    symlinkSync(path.join(root, "node_modules"), path.join(repo, "node_modules"), "dir");
    // lib/is-main-module.mjs: every guard below routes its main block through it (#563), so a fixture repo without it dies MODULE_NOT_FOUND before the assertion under test.
    for (const file of ["check-policy-snapshot.ts", "check-migration-collision.ts", "check-memory-decision-collision.ts", "check-migration-ledger.ts", "lib/ci-comparison-base.ts", "lib/is-main-module.mjs", "lib/redact-secrets.ts"]) {
      mkdirSync(path.dirname(path.join(repo, "scripts", file)), { recursive: true });
      cpSync(path.join(root, "scripts", file), path.join(repo, "scripts", file));
    }
    const scripts = ["check-policy-snapshot.ts", "check-migration-collision.ts", "check-memory-decision-collision.ts", "check-migration-ledger.ts"];
    // GitHub Actions maps its context onto the same CI_* names (ci/github/env.sh), so every
    // case must fail closed under either host's marker (#676).
    const hosts = [{}, { GITLAB_CI: "false", GITHUB_ACTIONS: "true" }];
    for (const script of scripts) for (const host of hosts) {
      const command = `node --import tsx scripts/${script}${script.includes("ledger") ? " --target=rag" : ""}`;
      const noBindings = run("bash", ["-ec", command], host, false);
      assert.match(noBindings.stderr, /must bind the fetched target commit/);
      // The real ledger sees no new RAG migrations and requires no DB request.
      const result = run("bash", ["-ec", `${before}\n${command}`], { ...host, SUPABASE_RAG_DB_URL: "postgres://unused.invalid/test" }, script.includes("ledger"));
      if (script.includes("collision")) assert.match(result.stderr, script.includes("memory") ? /already exists/ : /collides with/);
      if (script.includes("policy")) assert.match(result.stderr, /RLS snapshot not regenerated/);
      // Outside CI (a local `pnpm verify`) the origin/dev fallback stays available.
      run("bash", ["-ec", command], { GITLAB_CI: "false" });
      run("bash", ["-ec", `${before}\nexport ATC_COMPARISON_BASE_BRANCH=trunk\n${command}`], host, false);
      run("bash", ["-ec", `${before}\ngit update-ref refs/remotes/origin/release/1.2.3 ${common}\n${command}`], host, false);
    }
  }
  console.log(`OK: ${checks} fresh-Git comparison-base checks; effective before_script exports preserved${consumers ? "; four actual guard consumers exercised" : ""}.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
