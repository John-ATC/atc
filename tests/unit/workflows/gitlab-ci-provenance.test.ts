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

function job(name: string, src: string = ci): string {
  const start = src.indexOf(`\n${name}:\n`);
  if (start < 0) throw new Error(`missing GitLab job ${name}`);
  const tail = src.slice(start + 1);
  const next = tail.slice(name.length + 2).search(/^\S[^:]*:\n/m);
  return next < 0 ? tail : tail.slice(0, name.length + 2 + next);
}

const owned = readFileSync(path.join(root, "ci/gitlab/owned-isolation.mjs"), "utf8");
const SHARED_DB_GROUP = "atc-shared-test-db";
const nonJobKeys = new Set(["workflow", "stages", "default", "variables", "include"]);

/** Every real (non-template, non-global) top-level job name in .gitlab-ci.yml. */
function jobNames(src: string = ci): string[] {
  return [...src.matchAll(/^([A-Za-z_][\w-]*):/gm)].map(m => m[1]).filter(n => !nonJobKeys.has(n));
}

/** Indented block under a two-space key such as `script:` or `rules:`. */
function block(text: string, key: string): string | null {
  const start = text.search(new RegExp(`^ {2}${key}:\\n`, "m"));
  if (start < 0) return null;
  const out: string[] = [];
  for (const line of text.slice(start).split("\n").slice(1)) {
    if (/^ {2}\S/.test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

function jobScript(name: string): string[] {
  const body = block(job(name), "script") ?? "";
  return [...body.matchAll(/^ {4}- (.*)$/gm)].map(m => m[1].trim());
}

/** A YAML scalar's value: quotes removed, or a trailing ` # comment` dropped when unquoted. */
function scalar(raw: string): string {
  const value = raw.trim();
  const quoted = value.match(/^(["'])(.*?)\1(?:\s+#.*)?$/);
  return quoted ? quoted[2] : value.replace(/\s+#.*$/, "").trim();
}

/** The job's own text followed by that of every template it extends, nearest first (cycle-safe). */
function lineage(name: string, src: string = ci, seen: string[] = []): string[] {
  if (seen.includes(name)) return [];
  const text = job(name, src);
  const single = text.match(/^ {2}extends:[ \t]+(\S.*)$/m);
  const listed = block(text, "extends");
  const parents = single ? [scalar(single[1])] : listed ? [...listed.matchAll(/^ {4}-[ \t]+(\S.*)$/gm)].map(m => scalar(m[1])) : [];
  return [text, ...parents.flatMap(parent => lineage(parent, src, [...seen, name]))];
}

/** Rules a job effectively runs under: its own, else those of the nearest template that sets any. */
function effectiveRules(name: string, src: string = ci): string | null {
  for (const text of lineage(name, src)) {
    const rules = block(text, "rules");
    if (rules !== null) return rules;
  }
  return null;
}

/** True when the job (or a template it extends) holds the shared-DB lock. */
function holdsSharedDbLock(name: string, src: string = ci): boolean {
  return lineage(name, src).some(text => [...text.matchAll(/^ {2}resource_group:(.*)$/gm)].some(m => scalar(m[1]) === SHARED_DB_GROUP));
}

/** A condition keeps merge-request pipelines out only by pinning CI_PIPELINE_SOURCE to another source with no `||`. */
function pinsNonMergeRequestSource(condition: string): boolean {
  return !condition.includes("||") && /\$CI_PIPELINE_SOURCE == ["'](?!merge_request_event["'])[^"']+["']/.test(condition);
}

/** True when the job can be created in a merge_request_event pipeline. */
function runsOnMergeRequest(name: string, src: string = ci): boolean {
  const rules = effectiveRules(name, src);
  if (rules === null) return true; // no rules: runs whenever the workflow admits the pipeline
  return rules.split(/^ {4}- /m).slice(1).some(item => {
    if (/when:\s*never/.test(item)) return false;
    const condition = item.match(/^if:\s*(.*)$/m);
    return !condition || !pinsNonMergeRequestSource(condition[1]);
  });
}

const holderCommands = [
  "ci/gitlab/prepare-test-db.sh", "ci/gitlab/database-isolation.sh", "ci/gitlab/owned-isolation.sh",
  "ci/gitlab/isolation-checks.mjs", "owned-isolation-bindings.mjs", "rls:check", "grants:check", "test:cross-tenant",
  "apps/main/test/integration/rls.test.ts", "stripe-webhook.test.ts", "retrieval-scope-isolation.test.ts",
  "check-ledger-objects-db.test.ts",
];

describe("database_isolation single-holder invariant (#608)", () => {
  it("is one job holding the shared-DB lock, noninterruptible, with exactly one script entry", () => {
    const text = job("database_isolation");
    expect(text).toMatch(new RegExp(`^ {2}resource_group: ${SHARED_DB_GROUP}$`, "m"));
    expect(text).toMatch(/^ {2}interruptible: false$/m);
    expect(jobScript("database_isolation")).toEqual(["ci/gitlab/owned-isolation.sh"]);
    expect(text).not.toMatch(/^ {2}(trigger|parallel|extends):/m);
  });

  it("runs reset/apply and every live acceptance command under that one holder, in order", () => {
    // owned-isolation.mjs is what database_isolation executes; it spawns the one checks script.
    expect(owned).toContain('spawn("bash", ["ci/gitlab/database-isolation.sh"]');
    const reset = database.indexOf("ci/gitlab/prepare-test-db.sh main");
    expect(reset).toBeGreaterThan(-1);
    expect(database.indexOf("ci/gitlab/prepare-test-db.sh rag")).toBeGreaterThan(reset);
    for (const acceptance of [
      "node ci/gitlab/isolation-checks.mjs", "pnpm rls:check", "pnpm grants:check",
      "apps/main/test/integration/rls.test.ts", "apps/main/test/integration/stripe-webhook.test.ts",
      "retrieval-scope-isolation.test.ts", "check-ledger-objects-db.test.ts", "pnpm test:cross-tenant",
    ]) {
      expect(database.indexOf(acceptance), `${acceptance} must follow the reset in the same script`).toBeGreaterThan(reset);
    }
  });

  it("lets no other job run the holder's reset or acceptance commands", () => {
    for (const name of jobNames()) {
      if (name === "database_isolation") continue;
      const body = job(name);
      for (const command of holderCommands) {
        // nightly_full_test is its own single holder (asserted below) and invokes the shared script.
        if (name === "nightly_full_test" && command === "ci/gitlab/database-isolation.sh") continue;
        expect(body, `${name} must not carry ${command} (splitting the holder reintroduces the seam)`).not.toContain(command);
      }
    }
  });

  it("gives every shared-DB job a noninterruptible lock and keeps it off merge_request_event", () => {
    const holders = jobNames().filter(n => holdsSharedDbLock(n));
    expect(holders).toEqual(expect.arrayContaining(["database_isolation", "nightly_full_test", "test_database_drift"]));
    for (const name of holders) {
      expect(lineage(name).join("\n"), `${name} must be interruptible: false`).toMatch(/^ {2}interruptible: false$/m);
      expect(runsOnMergeRequest(name), `${name} references ${SHARED_DB_GROUP} yet can run on merge_request_event`).toBe(false);
    }
    // Guard the detector itself: an ordinary MR job must register as MR-reachable.
    expect(runsOnMergeRequest("typecheck")).toBe(true);
  });

  describe("detector spellings (inline pipelines)", () => {
    const mrRule = "  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'\n";
    const lockedTemplate = `\n.locked:\n  resource_group: ${SHARED_DB_GROUP}\n  interruptible: false\n`;
    const flagged = (src: string, name = "rogue"): boolean => jobNames(src).filter(n => holdsSharedDbLock(n, src)).includes(name) && runsOnMergeRequest(name, src);
    const spellings: Record<string, string> = {
      "plain lock": `\nrogue:\n  resource_group: ${SHARED_DB_GROUP}\n${mrRule}`,
      "trailing comment": `\nrogue:\n  resource_group: ${SHARED_DB_GROUP} # lock\n${mrRule}`,
      "double-quoted lock": `\nrogue:\n  resource_group: "${SHARED_DB_GROUP}"\n${mrRule}`,
      "single-quoted lock with comment": `\nrogue:\n  resource_group: '${SHARED_DB_GROUP}' # lock\n${mrRule}`,
      "quoted single extends": `${lockedTemplate}\nrogue:\n  extends: ".locked"\n${mrRule}`,
      "single-quoted extends with comment": `${lockedTemplate}\nrogue:\n  extends: '.locked' # lock\n${mrRule}`,
      "quoted list extends": `${lockedTemplate}\nrogue:\n  extends:\n    - ".other"\n    - '.locked'\n${mrRule}\n.other:\n  script: [true]\n`,
    };
    for (const [label, src] of Object.entries(spellings)) {
      it(`flags a merge-request job with a ${label}`, () => expect(flagged(src)).toBe(true));
    }

    it("does not flag a different group or a lock mentioned only in a comment", () => {
      expect(holdsSharedDbLock("rogue", `\nrogue:\n  resource_group: "other-group"\n${mrRule}`)).toBe(false);
      expect(holdsSharedDbLock("rogue", `\nrogue:\n  resource_group: other # ${SHARED_DB_GROUP}\n${mrRule}`)).toBe(false);
    });

    it("terminates on an extends cycle", () => {
      expect(lineage("a", "\na:\n  extends: \"b\"\nb:\n  extends: 'a'\n")).toHaveLength(2);
    });
  });
});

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
