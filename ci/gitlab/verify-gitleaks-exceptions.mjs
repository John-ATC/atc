#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(realpathSync(fileURLToPath(import.meta.url)));
const root = path.resolve(here, "../..");
execFileSync("bash", [path.join(here, "assert-git-metadata.sh")], { stdio: "inherit" });
const manifest = JSON.parse(readFileSync(path.join(here, "gitleaks-history-exceptions.json"), "utf8"));
const ignored = readFileSync(path.join(here, "gitleaks-history.ignore"), "utf8")
  .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
const fail = message => { throw new Error(message); };
if (manifest.schema_version !== 1 || manifest.gitleaks_version !== "8.24.3" ||
    manifest.exception_count !== 28 || manifest.fixture_count !== 17 || manifest.noncredential_count !== 8 || manifest.derived_checksum_count !== 3 ||
    !/^[a-f0-9]{64}$/.test(manifest.authority_sha256) || !/^[a-f0-9]{64}$/.test(manifest.derived_authority_sha256) || manifest.exceptions.length !== 28) {
  fail("The reviewed historical exception policy must contain exactly 28 entries (17 fixtures, 8 noncredentials, 3 derived checksums).");
}
const fingerprints = new Set();
const counts = { fixture_proven: 0, noncredential_false_positive: 0, derived_checksum: 0 };
for (const row of manifest.exceptions) {
  if (!/^[a-f0-9]{40}$/.test(row.commit) || !/^[a-f0-9]{64}$/.test(row.blob_sha256) ||
      !/^[a-z0-9-]+$/.test(row.rule) || !row.path || row.path.includes(":") ||
      row.path.startsWith("/") || row.path.split("/").includes("..") ||
      !Number.isInteger(row.line) || row.line < 1 || !/^ATC-(?:DERIVED-)?\d{3}$/.test(row.review_id) ||
      row.authority_sha256 !== (row.classification === "derived_checksum" ? manifest.derived_authority_sha256 : manifest.authority_sha256) || typeof row.reason !== "string" || !row.reason.trim() ||
      !Object.hasOwn(counts, row.classification)) fail("Malformed historical exception metadata.");
  const expected = `${row.commit}:${row.path}:${row.rule}:${row.line}`;
  if (row.fingerprint !== expected || fingerprints.has(expected)) fail("Only unique commit-qualified fingerprints are allowed.");
  fingerprints.add(expected);
  counts[row.classification]++;
  const blob = execFileSync("git", ["show", `${row.commit}:${row.path}`], { cwd: root, maxBuffer: 10 * 1024 * 1024 });
  if (createHash("sha256").update(blob).digest("hex") !== row.blob_sha256) fail("Historical exception source hash differs from its review.");
  if (row.classification === "derived_checksum") {
    const contract = JSON.parse(blob);
    const captured = contract.helpers[row.referenced_helper];
    const helper = execFileSync("git", ["show", `${row.commit}:${row.referenced_helper}`], { cwd: root });
    const oid = execFileSync("git", ["rev-parse", `${row.commit}:${row.referenced_helper}`], { cwd: root, encoding: "utf8" }).trim();
    const digest = createHash("sha256").update(helper).digest("hex");
    if (captured !== digest || captured !== row.captured_value || digest !== row.referenced_blob_sha256 ||
        oid !== row.referenced_blob_oid || row.captured_value_equals_derived_sha256 !== true ||
        !blob.toString("utf8").split("\n")[row.line - 1].includes(captured)) {
      fail("A historical contract detection is not the exact derived helper checksum.");
    }
  }
}
if (counts.fixture_proven !== 17 || counts.noncredential_false_positive !== 8 || counts.derived_checksum !== 3 || ignored.length !== 28 ||
    new Set(ignored).size !== 28 || ignored.some(row => !fingerprints.has(row))) {
  fail("The Gitleaks ignore file differs from the exact reviewed fingerprint set.");
}
console.log("OK: 28 exact historical fingerprints, 17 fixtures / 8 noncredentials / 3 derived checksums; all reviewed blob hashes match.");
