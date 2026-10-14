#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-workspace-resources-"));
const receipt = path.join(temp, "receipt.json");
try {
  writeFileSync(path.join(temp, "pnpm"), `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(process.env.RECEIPT, JSON.stringify({ args: process.argv.slice(2), options: process.env.NODE_OPTIONS }));
process.exit(Number(process.env.CHILD_STATUS || 0));
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${temp}:${process.env.PATH}`, RECEIPT: receipt, NODE_OPTIONS: "--max-old-space-size=8192" };
  for (const command of ["typecheck", "build"]) {
    const result = spawnSync("bash", ["ci/gitlab/run-workspace.sh", command], { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(receipt)), {
      args: ["--recursive", "--workspace-concurrency=1", command],
      options: "--max-old-space-size=2048",
    });
    const failed = spawnSync("bash", ["ci/gitlab/run-workspace.sh", command], { cwd: root, env: { ...env, CHILD_STATUS: "42" } });
    assert.equal(failed.status, 42, "A failing workspace must fail the job.");
    rmSync(receipt, { force: true });
    const overridden = spawnSync("bash", ["ci/gitlab/run-workspace.sh", command], { cwd: root, env: { ...env, GIT_REPLACE_REF_BASE: "" } });
    assert.equal(overridden.status, 1, "Git metadata overrides must fail before workspace execution.");
    assert.throws(() => readFileSync(receipt), /ENOENT/);
  }
  for (const args of [[], ["lint"], ["--filter=@atc/rag"], ["typecheck", "--filter=@atc/rag"], ["build", "--filter=@atc/rag"], ["build", "--webpack"]]) {
    rmSync(receipt, { force: true });
    const result = spawnSync("bash", ["ci/gitlab/run-workspace.sh", ...args], { cwd: root, env });
    assert.equal(result.status, 2);
    assert.throws(() => readFileSync(receipt), /ENOENT/);
  }
  console.log("OK: full workspace typecheck and build are serialized, heap-bounded and fail closed.");
} finally { rmSync(temp, { recursive: true, force: true }); }
