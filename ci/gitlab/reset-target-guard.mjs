// The RAG database that carries a TEST name in CI is the shared, live one (#685), so a reset is
// refused by what its URL names, never by what the variable or the target is called.
// Run: RESET_GUARD_DB_URL=<url> node ci/gitlab/reset-target-guard.mjs main|rag
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

// The job's own disposable services: owned-isolation-bindings.mjs binds them to `docker`.
const local = new Set(["docker", "localhost", "127.0.0.1", "[::1]"]);
const reference = /^[a-z0-9]{20}$/;

/** The reason to refuse, or null. A reason never contains any part of the URL.
 * @param {string|undefined} target @param {string|undefined} databaseUrl @param {string|undefined} sharedRef
 * @returns {string|null} */
export function resetRefusal(target, databaseUrl, sharedRef) {
  if (target !== "main" && target !== "rag") return "the target is neither main nor rag";
  if (sharedRef && !reference.test(sharedRef)) return "ATC_SHARED_RAG_PROJECT_REF is not a project reference";
  const raw = databaseUrl ?? "";
  const scheme = /^postgres(?:ql)?:\/\//i.exec(raw)?.[0];
  if (!scheme) return "the database URL is not a Postgres URL";
  // The reset client and the migration CLI do not read a URL the way Node does: one splits the
  // credentials at the first "@", both accept several hosts, and a parameter can replace the host.
  // Only a form every reader resolves to the same single host is judged at all.
  if (/[?#]/.test(raw)) return "the database URL carries parameters or a fragment, which can replace its host";
  if (/[\s\\\u0000-\u001f\u007f]/.test(raw)) return "the database URL contains whitespace, a backslash or a control character";
  const rest = raw.slice(scheme.length);
  if (rest.split("@").length > 2) return "the database URL has more than one @, so its host is ambiguous";
  const authority = rest.split("/")[0];
  if (authority.includes(",")) return "the database URL names more than one host";
  const at = authority.indexOf("@");
  const hostPort = authority.slice(at + 1).toLowerCase();
  if (hostPort.includes("%")) return "the host of the database URL is percent-encoded";
  const host = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d{1,5})?$/.exec(hostPort)?.[1];
  let parsed, user, decoded;
  try {
    parsed = new URL(raw);
    user = decodeURIComponent(at < 0 ? "" : authority.slice(0, at).split(":")[0]).toLowerCase();
    decoded = decodeURIComponent(raw);
  } catch { return "the database URL cannot be parsed"; }
  if (!host || parsed.hostname.toLowerCase() !== host) return "the host of the database URL cannot be read";
  // Anywhere in the URL, local or not: the pooler carries the reference in the user name, a direct connection in the host.
  if (sharedRef && [raw, decoded].some(form => form.toLowerCase().includes(sharedRef))) return "the URL names the shared RAG project";
  if (local.has(host)) return null;
  if (!sharedRef) return "ATC_SHARED_RAG_PROJECT_REF is not set, so a remote database cannot be told from the shared RAG one";
  // A raw address or an unfamiliar name carries no project reference, so nothing shows it is not the shared one.
  const named = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(host)?.[1]
    ?? (host.endsWith(".pooler.supabase.com") ? /^[a-z_][a-z0-9_]*\.([a-z0-9]{20})$/.exec(user)?.[1] : undefined);
  if (!named) return "the database URL does not show which project it reaches";
  return named === sharedRef ? "the URL names the shared RAG project" : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const reason = resetRefusal(process.argv[2], process.env.RESET_GUARD_DB_URL, process.env.ATC_SHARED_RAG_PROJECT_REF);
  if (reason) {
    console.error(`ERROR: refusing to reset the ${process.argv[2] ?? "unnamed"} database: ${reason} (#685).`);
    process.exit(1);
  }
}
