// `.mjs`, not `.ts`, is load-bearing: check:pii-columns, check:node-runtime and
// check:action-runtimes run `node scripts/…` with no tsx loader, so every module
// they import must be runnable by bare node. Do not "tidy" this to match the
// directory's TypeScript siblings.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// True only when `moduleUrl` (pass `import.meta.url`) is the script node was
// launched on. Both sides are realpath'd, so directory/file symlinks, `/var` vs
// `/private/var`, spaces and URL-escaped characters all compare correctly. The
// older `import.meta.url === file://${argv[1]}` guards compared spellings and
// silently skipped the whole CLI when invoked through an alias (#563).
export function isMainModule(moduleUrl, entryPath = process.argv[1]) {
  // Resolved outside the guard below: a module that cannot resolve itself is an
  // unknown state, not evidence that it isn't main. Swallowing that into `false`
  // would skip the CLI with exit 0 — the #563 failure direction, reintroduced as
  // the error path of its own fix. Fail loud instead (D-091 #2).
  const selfPath = realpathSync(fileURLToPath(moduleUrl));
  if (!entryPath) return false;
  try {
    return realpathSync(entryPath) === selfPath;
  } catch {
    // An entry path that cannot be resolved cannot be the module node is running.
    return false;
  }
}
