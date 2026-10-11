#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const manifest = JSON.parse(readFileSync(path.join(here, "gitleaks-history-exceptions.json"), "utf8"));
const ignored = readFileSync(path.join(here, "gitleaks-history.ignore"), "utf8")
  .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
const fail = message => { throw new Error(message); };
if (manifest.schema_version !== 1 || manifest.gitleaks_version !== "8.24.3" ||
    manifest.exception_count !== 25 || manifest.fixture_count !== 17 || manifest.noncredential_count !== 8 ||
    !/^[a-f0-9]{64}$/.test(manifest.authority_sha256) || manifest.exceptions.length !== 25) {
  fail("The reviewed historical exception policy must contain exactly 25 entries (17 fixtures, 8 noncredentials).");
}
const fingerprints = new Set();
const counts = { fixture_proven: 0, noncredential_false_positive: 0 };
for (const row of manifest.exceptions) {
  if (!/^[a-f0-9]{40}$/.test(row.commit) || !/^[a-f0-9]{64}$/.test(row.blob_sha256) ||
      !/^[a-z0-9-]+$/.test(row.rule) || !row.path || row.path.includes(":") ||
      row.path.startsWith("/") || row.path.split("/").includes("..") ||
      !Number.isInteger(row.line) || row.line < 1 || !/^ATC-\d{3}$/.test(row.review_id) ||
      row.authority_sha256 !== manifest.authority_sha256 || typeof row.reason !== "string" || !row.reason.trim() ||
      !Object.hasOwn(counts, row.classification)) fail("Malformed historical exception metadata.");
  const expected = `${row.commit}:${row.path}:${row.rule}:${row.line}`;
  if (row.fingerprint !== expected || fingerprints.has(expected)) fail("Only unique commit-qualified fingerprints are allowed.");
  fingerprints.add(expected);
  counts[row.classification]++;
  const blob = execFileSync("git", ["show", `${row.commit}:${row.path}`], { cwd: root, maxBuffer: 10 * 1024 * 1024 });
  if (createHash("sha256").update(blob).digest("hex") !== row.blob_sha256) fail("Historical exception source hash differs from its review.");
}
if (counts.fixture_proven !== 17 || counts.noncredential_false_positive !== 8 || ignored.length !== 25 ||
    new Set(ignored).size !== 25 || ignored.some(row => !fingerprints.has(row))) {
  fail("The Gitleaks ignore file differs from the exact reviewed fingerprint set.");
}
console.log("OK: 25 exact historical fingerprints, 17 fixtures / 8 noncredentials; all reviewed blob hashes match.");
