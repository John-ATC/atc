// Two places decide whether a path is "documentation", and they must not drift apart:
//
//   1. ci/gitlab/verify-audit-markers.sh  — decides which audit markers an MR needs (D-395).
//   2. .gitlab-ci.yml  .code_change_rules — decides whether the heavy jobs run at all.
//
// (2) has to be a positive allowlist of CODE paths, because GitLab's `changes:` means "any
// changed file matches" and cannot express "unless only documents changed". That makes its
// failure direction SILENT: a code path nobody listed simply stops being tested, and the
// pipeline stays green while it happens. This file turns that into a loud failure.
//
// The assertion is deliberately one-sided. Over-triggering is safe — a README under apps/
// matching apps/**/* just runs more than it needs to — so only the dangerous direction is
// enforced: no tracked CODE path may be unmatched by the allowlist.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const read = (p) => readFileSync(path.join(root, p), "utf8");

// The predicate, lifted verbatim in behaviour from verify-audit-markers.sh. It is duplicated
// rather than imported because that file is shell; the parity check below is what keeps the
// two honest, and it fails if the shell is edited without updating this copy.
const CODE_TREES = ["apps/main/content/help/", ".claude/", ".agents/", ".codex/"];
const DOC_EXT = /\.(md|mdx|txt|rst|adoc|html?|css|pdf|png|jpe?g|gif|svg|webp|ico|diff|patch|csv)$/i;
const isDoc = (p) =>
  !CODE_TREES.some((t) => p.startsWith(t)) &&
  (/\.md$/i.test(p) || ((p.startsWith("docs/") || p.startsWith("specs/")) && DOC_EXT.test(p)));

// --- 1. the duplicated predicate still matches the shell it mirrors ---------------------
const shell = read("ci/gitlab/verify-audit-markers.sh");
for (const tree of CODE_TREES) {
  assert.ok(
    shell.includes(`"${tree}"`),
    `verify-audit-markers.sh no longer excludes ${tree}; update CODE_TREES here to match.`,
  );
}
const shellExt = shell.match(/const DOC_EXT=(\/.*\/i);/);
assert.ok(shellExt, "Could not find DOC_EXT in verify-audit-markers.sh.");
assert.equal(
  shellExt[1].replace(/\\\\/g, "\\"),
  DOC_EXT.toString(),
  "DOC_EXT drifted between verify-audit-markers.sh and this file.",
);
// Constants alone are not enough: dropping the `specs/` prefix or the bare `.md` clause from
// the shell's isDoc body would leave CODE_TREES and DOC_EXT untouched and slip past. Pin the
// body's load-bearing clauses too.
for (const clause of ['/\\.md$/i.test(p)', 'p.startsWith("docs/")', 'p.startsWith("specs/")', "DOC_EXT.test(p)"]) {
  assert.ok(
    shell.includes(clause),
    `verify-audit-markers.sh no longer contains \`${clause}\`; the predicate here has drifted from it.`,
  );
}

// --- 2. every tracked CODE path is matched by the .gitlab-ci.yml allowlist ---------------
const ci = read(".gitlab-ci.yml");
const block = ci.slice(ci.indexOf(".code_change_rules:"));
const firstRule = block.indexOf("    - if:");
const secondRule = block.indexOf("    - if:", firstRule + 1);
assert.ok(firstRule > -1 && secondRule > firstRule, "Could not locate .code_change_rules' merge-request rule.");
const globs = [...block.slice(firstRule, secondRule).matchAll(/^\s+- "(.+)"$/gm)].map((m) => m[1]);
assert.ok(globs.length > 20, `Expected the code allowlist, found ${globs.length} globs.`);

// GitLab matches `changes:` with `File.fnmatch?(glob, path, FNM_PATHNAME|FNM_DOTMATCH|FNM_EXTGLOB)`
// — lib/gitlab/ci/build/rules/rule/clause/changes.rb. So ** spans separators, * does not, and a
// wildcard DOES match a leading dot (apps/**/* covers apps/main/.env.example; without DOTMATCH it
// would not, and seven tracked dotfiles would silently stop being tested). This mirrors the first
// two flags. EXTGLOB's brace syntax is deliberately not modelled: a `{a,b}` glob is escaped to a
// literal here, so it matches fewer paths than GitLab would and the assertion below fails loudly
// rather than passing on a path GitLab covers but this file thinks it does not.
const toRegExp = (glob) =>
  new RegExp(
    "^" +
      glob
        .split(/(\*\*\/|\*\*|\*|\?|\.)/)
        .map((part) =>
          part === "**/" ? "(?:[^/]+/)*"
          : part === "**" ? ".*"
          : part === "*" ? "[^/]*"
          : part === "?" ? "[^/]"
          : part === "." ? "\\."
          : part.replace(/[\\^$+(){}\[\]|]/g, "\\$&"),
        )
        .join("") +
      "$",
  );
const matchers = globs.map(toRegExp);
const matched = (p) => matchers.some((m) => m.test(p));

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
assert.ok(tracked.length > 1000, `Expected a full file list, got ${tracked.length}.`);

const unguarded = tracked.filter((p) => !isDoc(p) && !matched(p));
assert.deepEqual(
  unguarded,
  [],
  `These tracked CODE paths are not matched by .code_change_rules, so a merge request\n` +
    `touching only them would skip typecheck, lint, unit_tests, guards_build and the rest\n` +
    `while still reporting green. Add a glob for each to .gitlab-ci.yml:\n  ` +
    unguarded.slice(0, 40).join("\n  "),
);

// A doc-only change must not trigger the heavy jobs, or the routing buys nothing. A handful
// of READMEs sit inside code directories and are swept up by globs like apps/**/* — GitLab's
// `changes:` cannot express "all of X except Y". Over-triggering is the SAFE direction (it
// runs more than needed, never less), so these are baselined rather than fixed. The list is
// exact so that a new document under a code path has to be acknowledged here, the same way
// the scripts/*-baseline.txt guards work.
const KNOWN_OVERTRIGGERS = [
  "apps/main/load-tests/README.md",
  "apps/main/test/error-injection/README.md",
  "apps/rag/README.md",
  "scripts/eval/ocr-deck-plans/README.md",
  "test-data/fixtures/EXPECTED_COUNTS.md",
  "tests/load/k6/README.md",
  "vendor/guarded-braces/README.md",
];
const docs = tracked.filter(isDoc);
assert.ok(docs.length > 50, `Expected tracked documents, found ${docs.length}.`);
const docsThatTrigger = docs.filter(matched).sort();
assert.deepEqual(
  docsThatTrigger,
  [...KNOWN_OVERTRIGGERS].sort(),
  `The set of documents that still trigger the heavy suite has changed. Adding one costs a\n` +
    `full pipeline on a doc edit; removing one is free. Update KNOWN_OVERTRIGGERS to match:\n  ` +
    docsThatTrigger.join("\n  "),
);

// --- 3. the guard that survives a doc-only MR actually covers MEMORY --------------------
const memoryGlobs = [...ci.slice(ci.indexOf("memory_guard:")).matchAll(/^\s+- "(MEMORY[^"]*)"$/gm)].map((m) => m[1]);
for (const f of ["MEMORY.md", "MEMORY-INDEX.md", "MEMORY-INDEX-ARCHIVE.md"]) {
  assert.ok(
    memoryGlobs.includes(f),
    `memory_guard does not watch ${f}; a change to it would lose check:memory-decision-collision.`,
  );
  assert.ok(isDoc(f), `${f} is classified as code, so memory_guard is redundant — reconcile the two.`);
}

console.log(
  `OK: ${tracked.length} tracked paths classified; ${docs.length} documents trigger no heavy job, ` +
    `every code path is matched by .code_change_rules, the predicate matches ` +
    `verify-audit-markers.sh, and memory_guard covers all three MEMORY files.`,
);
