#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseCLI } from "vitest/node";

const source = readFileSync(new URL("./nightly-tests.sh", import.meta.url), "utf8");
const match = source.match(/run_stage rag_suite pnpm --dir apps\/rag run test (.+) \|\| :/);
assert.ok(match, "nightly RAG command must remain reviewable");
const args = match[1].split(/\s+/);
const temp = mkdtempSync(path.join(tmpdir(), "atc-nightly-arguments-"));
try {
  writeFileSync(path.join(temp, "package.json"), JSON.stringify({ packageManager: "pnpm@11.1.3", scripts: { test: "node argv.cjs" } }));
  writeFileSync(path.join(temp, "argv.cjs"), "require('node:fs').writeFileSync('argv.json', JSON.stringify(process.argv.slice(2)));\n");
  const forwarded = extra => {
    const result = spawnSync("pnpm", ["--dir", temp, "run", "test", ...extra], { encoding: "utf8", timeout: 20_000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(path.join(temp, "argv.json"), "utf8"));
  };
  const actual = parseCLI(["vitest", "run", ...forwarded(args)]).options;
  assert.deepEqual(actual.reporter, ["default", "json"]);
  assert.equal(actual.outputFile, "rag-vitest-report.json");
  assert.equal(actual.fileParallelism, false);
  const regressed = parseCLI(["vitest", "run", ...forwarded(["--", ...args])]).options;
  assert.equal(regressed.reporter, undefined);
  assert.equal(regressed.outputFile, undefined);
  assert.equal(regressed.fileParallelism, undefined);
  assert.deepEqual(regressed["--"], args);
  console.log("OK: real pnpm forwards nightly options to installed Vitest; the extra separator loses all three options.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
