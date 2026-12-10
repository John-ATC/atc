// How a failed scheduled job reaches the operator (#666): one open issue per job, found again by
// its fixed title and commented on while the job keeps failing. This repository is public, so the
// text carries the job's name and the run's address and never anything a job found.
// Run: ATC_NEEDS='<toJSON(needs)>' ATC_RUN_URL=<url> GH_TOKEN=<token> node ci/github/report-scheduled-failure.mjs
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const label = "scheduled-job-failure";
const jobs = ["schedule_gate", "test_database_drift", "contract_canary", "prod_drift", "supabase_advisor", "release_token_guard", "release_token_expiry"];
export const title = job => `Scheduled job failing: ${job}`;

/** The jobs to report, from the workflow's `needs` context.
 * @param {string|undefined} needsJson @returns {string[]} */
export function failedJobs(needsJson) {
  const needs = JSON.parse(needsJson ?? "");
  const names = Object.keys(needs);
  if (names.length !== jobs.length || jobs.some(job => !names.includes(job))) throw new Error("the needs context does not list exactly the scheduled jobs");
  return jobs.filter(job => {
    const result = needs[job]?.result;
    if (!["success", "failure", "cancelled", "skipped"].includes(result)) throw new Error(`unknown result for ${job}`);
    return result === "failure" || result === "cancelled";
  });
}

/** @param {{ needsJson: string|undefined, runUrl: string|undefined, gh: (args: string[]) => string }} input @returns {string[]} what was done, one line per job */
export function report({ needsJson, runUrl, gh }) {
  if (!/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/[1-9][0-9]*$/.test(runUrl ?? "")) throw new Error("the run address is missing or malformed");
  const failed = failedJobs(needsJson);
  if (!failed.length) return [];
  gh(["label", "create", label, "--color", "B60205", "--description", "A scheduled CI job failed; see the linked run", "--force"]);
  const open = JSON.parse(gh(["issue", "list", "--state", "open", "--label", label, "--limit", "100", "--json", "number,title"]));
  return failed.map(job => {
    const existing = open.find(issue => issue.title === title(job));
    if (existing) {
      gh(["issue", "comment", String(existing.number), "--body", `\`${job}\` failed again: ${runUrl}`]);
      return `${job}: commented on #${existing.number}`;
    }
    gh(["issue", "create", "--title", title(job), "--label", label, "--body",
      `The scheduled job \`${job}\` failed: ${runUrl}\n\nThe run's log says which step failed. What a job found is deliberately not copied here, because issues in this repository are public. This issue is commented on again each time the job fails; close it once the job is green.`]);
    return `${job}: opened an issue`;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const done = report({ needsJson: process.env.ATC_NEEDS, runUrl: process.env.ATC_RUN_URL, gh: args => execFileSync("gh", args, { encoding: "utf8" }) });
  console.log(done.length ? done.join("\n") : "No scheduled job failed.");
}
