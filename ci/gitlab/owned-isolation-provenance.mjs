import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import path from "node:path";

/** @param {string} root @param {string} [expected] */
export function checkedSource(root, expected) {
  execFileSync("bash", [path.join(root, "ci/gitlab/assert-git-metadata.sh")], {
    cwd: root, env: process.env, stdio: ["ignore", "ignore", "pipe"], timeout: 10_000,
  });
  const git = (/** @type {string[]} */ args) => execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: root, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const commit = git(["rev-parse", "HEAD"]);
  const tree = git(["rev-parse", "HEAD^{tree}"]);
  if (!/^[0-9a-f]{40}$/.test(commit) || (expected !== undefined && commit !== expected)) {
    throw new Error("Owned checkout differs from the independently expected revision.");
  }
  // Nonignored untracked files can also become Next/build inputs, even though
  // every committed blob still matches. Ignored build caches and receipts are
  // intentionally outside this source boundary.
  if (git(["status", "--porcelain=v1", "--untracked-files=all"])) {
    throw new Error("Owned checkout contains tracked changes or nonignored untracked files.");
  }
  // Git's stat cache/assume-unchanged bits are not proof of the bytes Next loads.
  // Read every tracked blob directly and compare its Git object identity.
  for (const entry of git(["ls-tree", "-rz", "--full-tree", "HEAD"]).split("\0").filter(Boolean)) {
    const split = entry.indexOf("\t");
    const [mode, type, oid] = entry.slice(0, split).split(" ");
    const filename = entry.slice(split + 1);
    if (split < 0 || type !== "blob" || !["100644", "100755"].includes(mode)
      || filename.split("/").some(part => part === "..") || path.isAbsolute(filename)) {
      throw new Error("Owned checkout has an unsupported tracked source shape.");
    }
    const fd = openSync(path.join(root, filename), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = fstatSync(fd);
      if (!before.isFile() || before.size > 64 * 1024 * 1024) throw new Error("Owned source file exceeds the read boundary.");
      const bytes = readFileSync(fd);
      const after = fstatSync(fd);
      const currentPath = lstatSync(path.join(root, filename));
      if (before.size !== bytes.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs
        || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino
        || currentPath.ino !== after.ino || currentPath.dev !== after.dev || !currentPath.isFile()
        || Boolean(before.mode & 0o111) !== (mode === "100755")
        || createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") !== oid) {
        throw new Error("Owned source bytes differ from the launched commit.");
      }
    } finally { closeSync(fd); }
  }
  return { commit, tree };
}

/** @param {string} filename */
export function readPrivateReceipt(filename) {
  if (!path.isAbsolute(filename)) throw new Error("Owned receipt must use an absolute path.");
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600
      || stat.uid !== process.getuid?.() || stat.size > 8192) {
      throw new Error("Owned receipt is not a private regular file.");
    }
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

/** @param {string} key @param {string} challenge @param {string} commit @param {string} tree @param {string} jobId */
export function healthSignature(key, challenge, commit, tree, jobId) {
  if (!/^[0-9a-f]{64}$/.test(key) || !/^[0-9a-f]{64}$/.test(challenge)) {
    throw new Error("Owned attestation key/challenge is malformed.");
  }
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(JSON.stringify(["atc-owned-health-v1", challenge, commit, tree, jobId])).digest("hex");
}

/** @param {string} filename @param {string} challenge @param {string} appDirectory */
export function ownedHealth(filename, challenge, appDirectory) {
  if (Object.hasOwn(process.env, "VERCEL_GIT_COMMIT_SHA") || Object.keys(process.env).some(k => k.startsWith("TEST_AUTH_BYPASS_"))) {
    throw new Error("Owned runtime cannot claim a provider or use an auth bypass.");
  }
  const receipt = readPrivateReceipt(filename);
  const root = path.resolve(appDirectory, "../..");
  if (receipt.schema !== 1 || receipt.root !== root || !/^\d+$/.test(receipt.jobId)
    || !/^[0-9a-f]{40}$/.test(receipt.commit) || !/^[0-9a-f]{40}$/.test(receipt.tree)) {
    throw new Error("Owned launch receipt does not identify this application.");
  }
  const source = checkedSource(root, receipt.commit);
  if (source.tree !== receipt.tree) throw new Error("Owned source tree changed after launch.");
  return {
    status: "ok", service: "main", commit: source.commit, commitSource: "owned-ci",
    attestation: { challenge, tree: source.tree, jobId: receipt.jobId,
      signature: healthSignature(receipt.key, challenge, source.commit, source.tree, receipt.jobId) },
  };
}

/** @param {unknown} body @param {{commit:string,tree:string,jobId:string,key:string}} expected @param {string} challenge */
export function verifyOwnedHealth(body, expected, challenge) {
  if (!body || typeof body !== "object") throw new Error("Owned health sentinel is malformed.");
  const health = /** @type {{status?:unknown,service?:unknown,commitSource?:unknown,commit?:unknown,attestation?:{tree?:unknown,jobId?:unknown,challenge?:unknown,signature?:unknown}}} */ (body);
  if (!/^[0-9a-f]{40}$/.test(expected.commit) || !/^[0-9a-f]{40}$/.test(expected.tree)
    || health.status !== "ok" || health.service !== "main" || health.commitSource !== "owned-ci"
    || health.commit !== expected.commit || health.attestation?.tree !== expected.tree
    || health.attestation?.jobId !== expected.jobId || health.attestation?.challenge !== challenge
    || typeof health.attestation?.signature !== "string"
    || !/^[0-9a-f]{64}$/.test(health.attestation.signature)) {
    throw new Error("Owned health sentinel did not attest the expected launch.");
  }
  const wanted = healthSignature(expected.key, challenge, expected.commit, expected.tree, expected.jobId);
  if (!timingSafeEqual(Buffer.from(wanted, "hex"), Buffer.from(health.attestation.signature, "hex"))) {
    throw new Error("Owned health sentinel signature is invalid.");
  }
  return { commit: expected.commit, source: /** @type {const} */ ("owned-ci") };
}
