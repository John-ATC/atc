// Warns before the release token expires (#665): the job that runs this fails, and scheduled.yaml's
// report_failure opens the issue. It prints the expiry date and nothing else about the token.
// Run: RELEASE_TOKEN=<token> GITHUB_REPOSITORY=<owner/name> node ci/github/token-expiry.mjs
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const warnDays = 21;

/** @returns {Promise<string>} the sentence to print; throws with the reason to fail */
export async function checkExpiry({ token, repository, now = Date.now(), fetch = globalThis.fetch }) {
  if (!token) throw new Error("RELEASE_TOKEN is not set");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) throw new Error("the repository name is missing or malformed");
  let response;
  try { response = await fetch(`https://api.github.com/repos/${repository}`, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "atc-release-token-check" }, redirect: "error" }); }
  catch { throw new Error("GitHub could not be reached"); }
  if (response.status === 401) throw new Error("GitHub rejects the release token: it has expired or been revoked");
  if (response.status !== 200) throw new Error(`the release token cannot read this repository (HTTP ${response.status})`);
  const header = response.headers.get("github-authentication-token-expiration");
  // A token with no expiry cannot be warned about, and the decision on #665 is a token that
  // expires: failing here is what makes a non-expiring one visible.
  if (!header) throw new Error("GitHub reports no expiry for the release token; it must be one that expires");
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (UTC|[+-]\d{4})$/.exec(header);
  const expires = match ? Date.parse(`${match[1]}T${match[2]}${match[3] === "UTC" ? "Z" : `${match[3].slice(0, 3)}:${match[3].slice(3)}`}`) : NaN;
  if (Number.isNaN(expires)) throw new Error("GitHub's expiry for the release token could not be read");
  const days = Math.floor((expires - now) / 86_400_000), date = new Date(expires).toISOString().slice(0, 10);
  if (days < warnDays) throw new Error(`the release token expires on ${date}, in ${Math.max(days, 0)} day(s): renew it (docs/cicd/github-actions-port.md)`);
  return `the release token expires on ${date}, in ${days} days`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { console.log(`OK: ${await checkExpiry({ token: process.env.RELEASE_TOKEN, repository: process.env.GITHUB_REPOSITORY })}.`); }
  catch (error) { console.error(`ERROR: ${error.message}.`); process.exit(1); }
}
