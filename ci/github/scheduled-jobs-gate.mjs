// Reads the repository variable ATC_SCHEDULED_JOBS for scheduled.yaml (#666) and says, per job,
// whether its timer may run it. A value that is not exactly a comma-separated list of the known
// names fails here, so a misspelt name is an error the operator hears about, never a job that
// quietly stays off, and a different-case name never switches one on.
// Run: ATC_SCHEDULED_JOBS=<value> GITHUB_OUTPUT=<file> node ci/github/scheduled-jobs-gate.mjs
import { appendFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const gated = ["contract_canary", "prod_drift", "supabase_advisor", "release_token_expiry"];

/** @param {string|undefined} value @returns {Record<string, boolean>} */
export function listed(value) {
  const names = value ? value.split(",") : [];
  const unknown = names.filter(name => !gated.includes(name));
  if (unknown.length) throw new Error(`ATC_SCHEDULED_JOBS has ${unknown.length} entr${unknown.length === 1 ? "y that is" : "ies that are"} not one of: ${gated.join(", ")}. Write the names exactly, separated by commas, with no spaces.`);
  if (new Set(names).size !== names.length) throw new Error("ATC_SCHEDULED_JOBS lists a job twice.");
  return Object.fromEntries(gated.map(job => [job, names.includes(job)]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let result;
  try { result = listed(process.env.ATC_SCHEDULED_JOBS); } catch (error) { console.error(`ERROR: ${error.message}`); process.exit(1); }
  for (const [job, on] of Object.entries(result)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${job}=${on}\n`);
    console.log(`${job}: ${on ? "runs on its timer" : "off"}`);
  }
}
