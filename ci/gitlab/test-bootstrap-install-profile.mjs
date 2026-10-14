#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(path.join(tmpdir(), "atc-bootstrap-profile-"));
const bin = path.join(temp, "bin");
const calls = path.join(temp, "pnpm-calls.txt");
mkdirSync(bin);
writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '24\\n'\n", { mode: 0o755 });
writeFileSync(path.join(bin, "corepack"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '11.1.3\\n'; else printf '%s\\n' "$*" >> "$PNPM_CALLS"; fi\n`, { mode: 0o755 });

function run(jobName, expectedInstall) {
  rmSync(calls, { force: true });
  const result = spawnSync("bash", ["ci/gitlab/bootstrap.sh"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: temp,
      CI_JOB_NAME: jobName,
      CI_PROJECT_DIR: path.join(temp, jobName),
      PNPM_CALLS: calls,
    },
    timeout: 20_000,
  });
  assert.equal(result.status, 0, `${jobName}: ${result.stdout}\n${result.stderr}`);
  const actual = readFileSync(calls, "utf8");
  assert.equal(actual, `config set store-dir ${path.join(temp, jobName, ".pnpm-store")}\n${expectedInstall}\n`);
}

try {
  run("e2e_local", "install --frozen-lockfile --network-concurrency=4 --child-concurrency=1");
  run("unit_tests", "install --frozen-lockfile");
  console.log("OK: E2E install concurrency is bounded; other jobs retain the default pnpm install profile.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
