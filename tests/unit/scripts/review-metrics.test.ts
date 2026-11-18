import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SCRIPT = path.join(ROOT, "scripts/review-metrics.sh");

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

type Issue = { iid: number; labels: string[]; description: string; notes?: string[] };

function report(issues: Issue[]) {
  dir = mkdtempSync(path.join(tmpdir(), "review-metrics-"));
  const repo = path.join(dir, "repo");
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "2026-11-10T12:00:00Z", GIT_COMMITTER_DATE: "2026-11-10T12:00:00Z" } });
  spawnSync("git", ["init", "-q", "-b", "dev", repo]);
  git("config", "user.email", "metrics@example.invalid"); git("config", "user.name", "Metrics");
  git("commit", "-q", "--allow-empty", "-m", "base");
  // Two merges into dev inside the window: the count must come from git, not from issues.
  for (const name of ["a", "b"]) {
    git("switch", "-q", "-c", name); git("commit", "-q", "--allow-empty", "-m", name);
    git("switch", "-q", "dev"); git("merge", "-q", "--no-ff", "-m", `merge ${name}`, name);
  }
  writeFileSync(path.join(dir, "issues.json"), JSON.stringify(issues.map(({ notes, ...i }) => i)));
  for (const i of issues) writeFileSync(path.join(dir, `notes-${i.iid}.json`), JSON.stringify((i.notes ?? []).map((body) => ({ body, system: false }))));
  // Stub glab: the issue list, then each issue's notes (one page each).
  writeFileSync(path.join(dir, "glab"), `#!/usr/bin/env node
const fs=require("node:fs"),url=process.argv.find(a=>a.startsWith("projects/"));
const m=url.match(/issues\\/(\\d+)\\/notes/), page=Number((url.match(/[?&]page=(\\d+)/)||[0,1])[1]);
const all=JSON.parse(fs.readFileSync(m ? "${dir}/notes-"+m[1]+".json" : "${dir}/issues.json","utf8"));
// Page 2 starts one item early, as if an issue created mid-run had shifted the boundary.
process.stdout.write(JSON.stringify(all.slice(Math.max(0, (page-1)*100-1), page*100)));
`, { mode: 0o755 });
  return spawnSync("bash", [SCRIPT, "--since", "2026-11-01", "--until", "2026-11-30"], {
    cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REVIEW_METRICS_REF: "dev" },
  });
}

describe("review-metrics.sh", () => {
  it("counts merges from git and attributes each traced escape to the check that should have caught it", () => {
    const result = report([
      { iid: 1, labels: ["bug"], description: "Broke deploys.\n\nIntroduced-by: !27\nShould-have-caught: defect-reviewer" },
      // A later note corrects the attribution; the last occurrence must win.
      { iid: 2, labels: ["bug"], description: "Introduced-by: !18\nShould-have-caught: none", notes: ["Re-traced.\nShould-have-caught: pre-pr-reviewer"] },
      { iid: 3, labels: ["bug"], description: "Pre-existing.\nIntroduced-by: none\nShould-have-caught: none" },
      { iid: 4, labels: ["bug"], description: "Nobody traced this one." },
      { iid: 5, labels: ["enhancement"], description: "Not a bug and not traced: ignored." },
    ]);
    expect(result.status, result.stderr).toBe(0);
    const [summary, traced, untraced] = result.stdout.trim().split("\n");
    expect(summary).toMatch(/^window=2026-11-01\.\.2026-11-30 ref=[0-9a-f]{7,} /);
    expect(summary.replace(/ ref=[0-9a-f]+/, "")).toBe("window=2026-11-01..2026-11-30 merges=2 traced=2 pipeline=0 d091-reviewer=0 pre-pr-reviewer=1 defect-reviewer=1 acceptance-verifier=0 none=0");
    expect(traced).toBe("traced: #1<-!27 #2<-!18");
    expect(untraced).toBe("untraced bugs: #4");
  });

  it("reads every page of issues, counting an issue a shifted page repeats only once", () => {
    const result = report(Array.from({ length: 101 }, (_, n) => ({ iid: n + 1, labels: ["bug"], description: "untraced" })));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.match(/^untraced bugs: (.*)$/m)?.[1].split(" ")).toHaveLength(101);
  });

  it("fails on a malformed or near-miss trace line rather than guessing what it meant", () => {
    // Each would otherwise be dropped silently: unparseable values, a bullet, bold, another case, trailing text.
    const result = report([
      { iid: 7, labels: ["bug"], description: "Introduced-by: MR 27\nShould-have-caught: reviewers" },
      { iid: 8, labels: [], description: "- Introduced-by: !9\n- Should-have-caught: pipeline" },
      { iid: 9, labels: [], description: "**Introduced-by:** !5\n**Should-have-caught:** pipeline" },
      { iid: 10, labels: ["bug"], description: "Introduced-By: !3\nShould-Have-Caught: pipeline" },
      { iid: 11, labels: ["bug"], description: "Introduced-by: !27 (vercelignore)\nShould-have-caught: d091-reviewer" },
    ]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("malformed trace lines: #7 #8 #9 #10 #11");
  });
});
