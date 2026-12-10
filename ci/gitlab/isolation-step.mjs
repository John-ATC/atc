import { spawn } from "node:child_process";
import { existsSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { atomicEvidence, readEvidence, safeFailure } from "./runtime-evidence.mjs";

const allowed = ["bindings-before", "revision", "before-receipt", "critical-decisions", "ledger-main", "reset-main", "migrate-main", "ledger-rag", "reset-rag", "migrate-rag", "schema-reload", "bindings-after"];
const filename = path.resolve(path.dirname(realpathSync(fileURLToPath(import.meta.url))), "../../ci-receipts/isolation-preparation.json");
try {
  const [substage, command, ...args] = process.argv.slice(2);
  if (process.env.ATC_OWNED_ISOLATION !== "true" || !allowed.includes(substage) || !command) throw new Error("Unsupported preparation step.");
  const previous = existsSync(filename) ? readEvidence(filename) : { schema: 1, steps: [] };
  if (!previous || !Array.isArray(previous.steps) || previous.steps.length > allowed.length
    || previous.steps.some(row => !row || !allowed.includes(row.substage))) throw new Error("Invalid saved preparation evidence.");
  const verified = previous.steps.map(row => ({
    substage: row.substage, attempted: true, completed: row.completed === true, exitCode: Number.isInteger(row.exitCode) && row.exitCode >= 0 && row.exitCode < 256 ? row.exitCode : null,
    signal: safeFailure(row).signal, code: row.code === null ? null : safeFailure(row).code,
    elapsedMs: Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0 ? row.elapsedMs : null,
  }));
  if (!isDeepStrictEqual({ schema: 1, steps: verified }, previous)) throw new Error("Invalid saved preparation evidence.");
  const steps = verified.slice(1 - allowed.length);
  const row = { substage, attempted: true, completed: false, exitCode: null, signal: null, code: null, elapsedMs: null };
  steps.push(row); atomicEvidence(filename, { schema: 1, steps });
  const began = performance.now();
  const child = spawn(command, args, { stdio: "inherit" });
  const result = await new Promise(resolve => {
    child.once("error", error => resolve(safeFailure(error)));
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal, code: null }));
  });
  Object.assign(row, result, { completed: true, elapsedMs: Math.floor(performance.now() - began) }); atomicEvidence(filename, { schema: 1, steps });
  process.exitCode = result.exitCode === 0 && result.signal === null ? 0 : result.exitCode || 1;
} catch {
  try { atomicEvidence(filename, { schema: 1, steps: [], status: "rejected", code: "EVIDENCE_UNAVAILABLE" }); }
  catch { try { rmSync(filename, { force: true }); } catch { /* Keep the caller's cleanup reachable after publication failure. */ } }
  console.error("ERROR: owned preparation evidence failed.");
  process.exitCode = 1;
}
