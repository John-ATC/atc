import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const ci = readFileSync(path.join(root, ".gitlab-ci.yml"), "utf8");
const database = readFileSync(path.join(root, "ci/gitlab/database-isolation.sh"), "utf8");
const preparation = readFileSync(path.join(root, "ci/gitlab/prepare-test-db.sh"), "utf8");
const nightlyHelper = readFileSync(path.join(root, "ci/gitlab/nightly-tests.sh"), "utf8");
const production = readFileSync(path.join(root, "ci/gitlab/deploy-production.sh"), "utf8");

function job(name: string): string {
  const start = ci.indexOf(`\n${name}:\n`);
  if (start < 0) throw new Error(`missing GitLab job ${name}`);
  const tail = ci.slice(start + 1);
  const next = tail.slice(name.length + 2).search(/^\S[^:]*:\n/m);
  return next < 0 ? tail : tail.slice(0, name.length + 2 + next);
}

describe("active GitLab mutable-state provenance", () => {
  it("retains real provider-neutral decisions and independent nightly and drift outcomes", () => {
    // 150s is watchdog headroom, NOT a performance assertion and not a measurement-derived bound:
    // 2.12x the worst spawn ever measured for #586 (70.8s, pre-fix script, host at load 29) and
    // 2.71x the worst post-fix spawn (55.3s), rounded up so ordinary host contention cannot fail
    // the suite. A null signal means the child was KILLED here by host starvation rather than
    // failing an assertion, which the first expectation reports as such.
    const result = spawnSync(process.execPath, ["ci/gitlab/test-provider-parity.mjs"], {
      cwd: root, encoding: "utf8", timeout: 150_000,
    });
    expect(result.signal, "test-provider-parity.mjs was killed at its ceiling (host starvation, not an assertion failure)").toBeNull();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  }, 155_000);

  it("rejects killed restore processes even after a tolerated diagnostic", () => {
    const result = spawnSync("bash", ["ci/gitlab/test-pg-restore-filter.sh"], {
      cwd: root, encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("posts and consumes exact-head audits across large diffs and all notes pages", () => {
    const result = spawnSync(process.execPath, ["ci/gitlab/test-audit-roundtrip.mjs"], {
      cwd: root, encoding: "utf8", timeout: 90_000,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  }, 95_000);

  it("binds each destructive reset to confirmation and its distinct non-production URL", () => {
    expect(preparation).toContain('CONFIRM_TEST_DB_RESET=true RESET_TARGET_DB_URL="$database_url"');
    expect(preparation).toContain('main) database_url=${SUPABASE_DB_URL:?}');
    expect(preparation).toContain('rag) database_url=${SUPABASE_RAG_DB_URL:?}');
    expect(database).toContain("ci/gitlab/prepare-test-db.sh main");
    expect(database).toContain("ci/gitlab/prepare-test-db.sh rag");
  });

  it("holds one noninterruptible lock from nightly preparation through both activated suites", () => {
    const nightly = job("nightly_full_test");
    expect(nightly).toContain("resource_group: atc-shared-test-db");
    expect(nightly).toContain("interruptible: false");
    expect(nightly).toContain("ci/gitlab/database-isolation.sh nightly");
    expect(nightly).not.toMatch(/^\s{2}needs:/m);
    expect(database).toContain('export SUPABASE_DB_URL="$SUPABASE_TEST_DB_URL"');
    expect(database).toContain('export SUPABASE_RAG_DB_URL="$SUPABASE_RAG_TEST_DB_URL"');
    expect(nightlyHelper).toContain("vitest-report.json");
    expect(nightlyHelper).toContain("rag-vitest-report.json");
  });

  it("requires exact source and prepared/staging receipts before production release APIs", () => {
    const productionJob = job("deploy_production");
    expect(production).toContain('verify-revision.sh "$CI_COMMIT_SHA"');
    expect(productionJob).toContain('cat ci-receipts/database.sha');
    expect(production).toContain('cat ci-receipts/staging.sha');
    expect(production).toContain('release.commit?.id !== process.env.EXPECTED_SHA');
    // Only the job token: the Free plan issues no release token (#652). The merge-back check is
    // its own job (ci/gitlab/test-release-merge-back.mjs), so retrying it redeploys nothing.
    expect(production).not.toContain("GITLAB_RELEASE_TOKEN");
    expect(production).not.toContain("merge_requests");
    expect(job("release_merge_back")).toContain("- deploy_production");
    expect(productionJob).toContain("interruptible: false");
  });
});
