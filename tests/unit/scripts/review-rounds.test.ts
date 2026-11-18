import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SCRIPT = path.join(ROOT, "scripts/review-rounds.sh");
const URL = "https://gitlab.example.invalid/team/atc/-/merge_requests/7";
const diff = (n: number) => String(n).repeat(64);
const head = (n: number) => String(n).repeat(40);
const marker = (prefix: string, d: number, h: number) => ({ body: `<!-- ${prefix} diff:${diff(d)} head:${head(h)} must-fix:0 -->\nreport` });

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

function rounds(notes: object[]): string {
  dir = mkdtempSync(path.join(tmpdir(), "review-rounds-"));
  writeFileSync(path.join(dir, "notes.json"), JSON.stringify(notes));
  // Stub glab: every notes page request gets the whole fixture (fewer than 100, so one page).
  writeFileSync(path.join(dir, "glab"), `#!/bin/sh\ncat "${path.join(dir, "notes.json")}"\n`, { mode: 0o755 });
  const result = spawnSync("bash", [SCRIPT, URL], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

describe("review-rounds.sh", () => {
  it("counts a fix commit as a new round but a diff-preserving rebase only as a new head", () => {
    // Round 1 at head 1; a fix (new diff, head 2); then a rebase that kept the diff (head 3).
    // The three-round cap ignores rebase-only re-audits, so they must not inflate `rounds`.
    const notes = [
      marker("d091-audit:v1", 1, 1), marker("prepr-audit:v1", 1, 1),
      marker("d091-audit:v1", 2, 2), marker("prepr-audit:v1", 2, 2),
      marker("d091-audit:v1", 2, 3), marker("prepr-audit:v1", 2, 3),
      { body: "Discussion that mentions diff: and head: but is not a marker" },
      // A comment quoting an older marker below its first line is not another round.
      { body: `Quoting the round-1 note:\n${marker("d091-audit:v1", 7, 7).body}` },
    ];
    expect(rounds(notes)).toBe("rounds=2 heads=3 d091=2 prepr=2 defect=0");
  });

  it("counts the optional defect review alongside the required two", () => {
    expect(rounds([marker("d091-audit:v1", 6, 6), marker("prepr-audit:v1", 6, 6), marker("defect-audit:v1", 6, 6)])).toBe("rounds=1 heads=1 d091=1 prepr=1 defect=1");
  });

  it("counts a doc-only MR's prepr rounds without a d091 marker", () => {
    expect(rounds([marker("prepr-audit:v1", 4, 4), marker("prepr-audit:v1", 5, 5)])).toBe("rounds=2 heads=2 d091=0 prepr=2 defect=0");
  });
});
