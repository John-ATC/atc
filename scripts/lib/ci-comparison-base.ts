import { execFileSync } from "node:child_process";

// GitHub Actions jobs get the same CI_* names from ci/github/env.sh, so both hosts enforce (#676).
function inCi(): boolean {
  return process.env.GITLAB_CI === "true" || process.env.GITHUB_ACTIONS === "true";
}

export function requireGitLabComparison(ok: boolean, reason: string): void {
  if (inCi() && !ok) {
    throw new Error(`CI comparison guard: ${reason}`);
  }
}

export function comparisonBase(variable: string, root: string): string {
  const base = process.env[variable] ?? "origin/dev";
  if (!inCi()) return base;
  execFileSync("bash", [`${root}/ci/gitlab/assert-git-metadata.sh`], { stdio: "pipe" });

  requireGitLabComparison(
    process.env.CI_PIPELINE_SOURCE !== "merge_request_event" ||
      Boolean(process.env.CI_PROJECT_ID) && process.env.CI_PROJECT_ID === process.env.CI_MERGE_REQUEST_PROJECT_ID,
    "comparison guards must run in the merge request target project",
  );
  const branch = process.env.CI_PIPELINE_SOURCE === "merge_request_event"
    ? process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME
    : process.env.CI_DEFAULT_BRANCH;
  requireGitLabComparison(
    Boolean(branch) && branch === process.env.ATC_COMPARISON_BASE_BRANCH &&
      /^[0-9a-f]{40}$/.test(base) && base === process.env.ATC_COMPARISON_BASE_SHA,
    `${variable} must bind the fetched target commit; source comparison-base.sh first`,
  );
  const actual = execFileSync("git", ["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  requireGitLabComparison(base === actual, `${variable} does not match the fetched target branch`);
  execFileSync("git", ["merge-base", base, "HEAD"], { cwd: root, stdio: "pipe" });
  return base;
}
