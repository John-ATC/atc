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
    const result = spawnSync(process.execPath, ["ci/gitlab/test-provider-parity.mjs"], {
      cwd: root, encoding: "utf8", timeout: 30_000,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  }, 35_000);

  it("rejects killed restore processes even after a tolerated diagnostic", () => {
    const result = spawnSync("bash", ["ci/gitlab/test-pg-restore-filter.sh"], {
      cwd: root, encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("posts and consumes exact-head audits across large diffs and all notes pages", () => {
    const result = spawnSync(process.execPath, ["ci/gitlab/test-audit-roundtrip.mjs"], {
      cwd: root, encoding: "utf8", timeout: 45_000,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  }, 50_000);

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
    expect(production).toContain('--data-urlencode "sha=${CI_COMMIT_SHA}"');
    expect(productionJob).toContain("interruptible: false");
  });
});
