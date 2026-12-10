// The RAG database that carries a TEST name in CI is the shared, live one (#685), so a reset is
// refused by what its URL names, never by what the variable is called.
// Run: RESET_GUARD_DB_URL=<url> node ci/gitlab/reset-target-guard.mjs main|rag
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

// The job's own disposable services: owned-isolation-bindings.mjs binds them to `docker`.
const local = new Set(["docker", "localhost", "127.0.0.1", "[::1]"]);

/** The reason to refuse, or null. A reason never contains any part of the URL.
 * @param {string} target @param {string|undefined} databaseUrl @param {string|undefined} sharedRef */
export function resetRefusal(target, databaseUrl, sharedRef) {
  if (target !== "main" && target !== "rag") return "the target is neither main nor rag";
  let url;
  try { url = new URL(databaseUrl ?? ""); } catch { return "the database URL cannot be parsed"; }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return "the database URL is not a Postgres URL";
  if (sharedRef && !/^[a-z0-9]{20}$/.test(sharedRef)) return "ATC_SHARED_RAG_PROJECT_REF is not a project reference";
  // Anywhere in the URL: the pooler carries the reference in the user name, a direct connection in the host.
  let decoded = databaseUrl;
  try { decoded = decodeURIComponent(databaseUrl); } catch { /* compare the raw form below */ }
  if (sharedRef && [databaseUrl, decoded].some(form => form.toLowerCase().includes(sharedRef))) return "the URL names the shared RAG project";
  if (target === "rag" && !local.has(url.hostname) && !sharedRef) {
    return "ATC_SHARED_RAG_PROJECT_REF is not set, so a remote RAG database cannot be told from the shared one";
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const reason = resetRefusal(process.argv[2], process.env.RESET_GUARD_DB_URL, process.env.ATC_SHARED_RAG_PROJECT_REF);
  if (reason) {
    console.error(`ERROR: refusing to reset the ${process.argv[2] ?? "unnamed"} database: ${reason} (#685).`);
    process.exit(1);
  }
}
