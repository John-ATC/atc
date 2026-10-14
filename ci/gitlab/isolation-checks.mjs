import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicEvidence, safeFailure } from "./runtime-evidence.mjs";

const moduleUrl = pathToFileURL(realpathSync(fileURLToPath(import.meta.url)));

export const families = [
  ["rls-snapshots", ["rls:check"], "targets"],
  ["grants", ["grants:check"], "targets"],
  ["main-rls", ["vitest", "run", "apps/main/test/integration/rls.test.ts"], "tests"],
  ["stripe-webhook", ["vitest", "run", "apps/main/test/integration/stripe-webhook.test.ts"], "tests"],
  ["rag-retrieval-scope", ["-C", "apps/rag", "exec", "vitest", "run", "test/integration/retrieval-scope-isolation.test.ts"], "tests"],
  ["ledger-objects", ["vitest", "run", "tests/integration/scripts/check-ledger-objects-db.test.ts"], "tests"],
  ["cross-tenant", ["test:cross-tenant"], "tests"],
];
export function examinedCounts(kind, output) {
  if (kind === "targets") {
    const lines = output.split(/\r?\n/);
    const passed = ["main", "rag"].filter(target => lines.filter(line => line === `[${target}] no drift`).length === 1).length;
    const failed = ["main", "rag"].filter(target => lines.some(line => line === `[${target}] RLS DRIFT DETECTED` || line === `[${target}] GRANTS DRIFT DETECTED`)).length;
    const skipped = ["main", "rag"].filter(target => lines.some(line => line.startsWith(`[${target}] SKIPPED — `))).length;
    return { unit: "database-targets", examined: passed + failed, passed, failed, skipped, total: 2, observed: passed + failed + skipped === 2 };
  }
  const report = JSON.parse(output);
  const rows = report.testResults?.flatMap(suite => suite.assertionResults);
  if (!Array.isArray(rows) || rows.some(row => !row || !["passed", "failed", "pending", "todo", "skipped", "disabled"].includes(row.status))) throw new Error("Invalid test evidence.");
  const passed = rows.filter(row => row.status === "passed").length;
  const failed = rows.filter(row => row.status === "failed").length;
  const skipped = rows.length - passed - failed;
  if (report.numTotalTests !== rows.length || report.numPassedTests !== passed || report.numFailedTests !== failed || report.success !== (failed === 0)) throw new Error("Inconsistent test evidence.");
  return { unit: "tests", examined: passed + failed, passed, failed, skipped, total: rows.length, observed: true };
}

export function initializeIsolationChecks(root, env = process.env) {
  const destination = path.join(root, "ci-receipts/isolation-families.json");
  const results = { schema: 1,
    commit: /^[0-9a-f]{40}$/.test(env.CI_COMMIT_SHA ?? "") ? env.CI_COMMIT_SHA : null,
    tree: /^[0-9a-f]{40}$/.test(env.ATC_OWNED_SOURCE_TREE ?? "") ? env.ATC_OWNED_SOURCE_TREE : null,
    jobId: /^\d{1,20}$/.test(env.CI_JOB_ID ?? "") ? env.CI_JOB_ID : null,
    passed: false, families: families.map(([family]) => ({ family, attempted: false, completed: false, accepted: false, exitCode: null, signal: null, code: null, elapsedMs: null, counts: null })) };
  const persist = () => atomicEvidence(destination, results);
  persist();
  return { results, persist };
}
export async function runIsolationChecks(root, env = process.env, launch = spawn) {
  const { results, persist } = initializeIsolationChecks(root, env);
  const directory = env.ATC_OWNED_EVIDENCE_DIR;
  if (!path.isAbsolute(directory ?? "") || !lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()
    || (lstatSync(directory).mode & 0o777) !== 0o700 || lstatSync(directory).uid !== process.getuid?.()) throw new Error("Private evidence directory required.");
  for (const [index, [name, args, kind]] of families.entries()) {
    const row = results.families[index];
    const report = path.join(directory, `${name}.json`);
    rmSync(report, { force: true });
    row.attempted = true; persist();
    let output = "", overflow = false;
    const began = performance.now();
    const commandArgs = kind === "tests" ? [...args, "--reporter=default", "--reporter=json", `--outputFile=${report}`] : args;
    const result = await new Promise(resolve => {
      const child = launch("pnpm", commandArgs, { cwd: root, env: { ...env, RLS_ALLOW_NO_TARGETS: "false", GRANTS_ALLOW_NO_TARGETS: "false" }, stdio: ["ignore", "pipe", "pipe"] });
      for (const [stream, target] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) stream.on("data", bytes => {
        target.write(bytes);
        if (Buffer.byteLength(output) + bytes.length <= 1024 * 1024) output += bytes.toString("utf8");
        else overflow = true;
      });
      child.once("error", error => resolve(safeFailure(error)));
      child.once("close", (code, signal) => resolve({ exitCode: code, signal, code: null }));
    });
    Object.assign(row, result, { completed: true, elapsedMs: Math.floor(performance.now() - began) });
    try {
      if (kind === "tests") {
        const stat = lstatSync(report);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) throw new Error("Unbounded test report.");
        output = readFileSync(report, "utf8");
      } else if (overflow) throw new Error("Unbounded target evidence.");
      row.counts = examinedCounts(kind, output);
    } catch { row.code = "EVIDENCE_UNAVAILABLE"; }
    row.accepted = row.exitCode === 0 && row.signal === null && row.counts?.observed === true
      && row.counts.examined > 0 && row.counts.skipped === 0 && row.counts.failed === 0;
    try { persist(); }
    finally { rmSync(report, { force: true }); }
    if (!row.accepted) return false;
  }
  results.passed = true; persist();
  return true;
}
if (process.argv[1] && existsSync(process.argv[1]) && moduleUrl.href === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.length !== 2 || process.env.ATC_OWNED_ISOLATION !== "true") throw new Error("Owned invocation required.");
    if (!await runIsolationChecks(path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../.."))) process.exitCode = 1;
  } catch { console.error("ERROR: required isolation family evidence is incomplete."); process.exitCode = 1; }
}
