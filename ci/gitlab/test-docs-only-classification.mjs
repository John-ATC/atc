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
// One named exception (#601): the agent trees are CODE for the audit markers (D-395 — they are the
// agents' own instructions) but are NOT in the shared allowlist, because only unit_tests can find
// a defect in them (D-397). unit_tests carries them in a rule of its own. The exception is asserted
// in BOTH directions below — exempt from the shared list, present in unit_tests' rule — since
// asserting only the first turns the exception into the silent hole this file exists to close.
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

// --- 2a. the agent-tree exception, both directions ----------------------------------------
const AGENT_TREE_GLOBS = [".claude/**/*", ".codex/**/*", ".agents/**/*"];
const AGENT_TREE_PREFIXES = AGENT_TREE_GLOBS.map((g) => g.replace("**/*", ""));
for (const prefix of AGENT_TREE_PREFIXES) {
  assert.ok(
    CODE_TREES.includes(prefix),
    `${prefix} is exempt from .code_change_rules but is no longer a CODE_TREES entry, so it would need no audit at all.`,
  );
}
// Direction 1: exempt from the shared list. A sample path per tree is used, not the literal glob,
// so a differently-spelled pattern that still matches is caught too.
for (const prefix of AGENT_TREE_PREFIXES) {
  assert.ok(
    !matched(`${prefix}sample/file.ts`),
    `.code_change_rules matches ${prefix}** again; #601 moved the agent trees to unit_tests' own rule. ` +
      `Re-adding them runs the whole heavy suite for an edit only unit_tests can fail on.`,
  );
}
// Direction 2: still present in unit_tests' own first rule. `.agents/` has no tracked file today,
// so the tracked-path check below cannot notice it going missing — the globs are asserted by name.
const unitStart = ci.indexOf("\nunit_tests:\n");
assert.ok(unitStart > -1, "Could not locate the unit_tests job.");
const unitBlock = ci.slice(unitStart + 1, ci.indexOf("\n\n", unitStart + 1));
const unitRuleStarts = [...unitBlock.matchAll(/^ {4}- if:/gm)].map((m) => m.index);
assert.ok(unitRuleStarts.length >= 2, "unit_tests lost its own rules; it must carry the agent trees and the shared list.");
const unitAgentGlobs = [...unitBlock.slice(unitRuleStarts[0], unitRuleStarts[1]).matchAll(/^\s+- "(.+)"$/gm)].map((m) => m[1]);
for (const glob of AGENT_TREE_GLOBS) {
  assert.ok(
    unitAgentGlobs.includes(glob),
    `unit_tests' own rule no longer contains ${glob}; an MR touching only that tree would skip unit_tests, ` +
      `which is the only job that can fail on it.`,
  );
}
assert.ok(
  unitBlock.includes("paths: *code_change_paths"),
  "unit_tests no longer aliases the shared allowlist (*code_change_paths); it would stop running for ordinary code.",
);
const agentMatchers = unitAgentGlobs.map(toRegExp);
const agentTreeCovered = (p) => AGENT_TREE_PREFIXES.some((t) => p.startsWith(t)) && agentMatchers.some((m) => m.test(p));

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
assert.ok(tracked.length > 1000, `Expected a full file list, got ${tracked.length}.`);

const unguarded = tracked.filter((p) => !isDoc(p) && !matched(p) && !agentTreeCovered(p));
assert.deepEqual(
  unguarded,
  [],
  `These tracked CODE paths are matched by neither .code_change_rules nor unit_tests' agent-tree rule, so a merge request\n` +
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
  ".github/pull_request_template.md",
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

// --- 4. no document is read by code without the heavy jobs being able to see it (#596) ---
// The predicate treats any *.md outside CODE_TREES as a document, and a doc-only MR skips every
// heavy job. If application, test or CI code READS such a file at runtime, an edit to it can break
// that code while the pipeline stays green — and nothing above can notice, because the classifier
// is behaving exactly as written. This guard runs in classification_guard, which is ungated on
// purpose (gating it by .code_change_rules would reproduce the hole it closes).
//
// Agent-tree Markdown is in the flagged set too, for the sharper #601 reason spelled out at the
// `agentTreeDoc` clause below: it is not `isDoc`, so the classifier never called it a document, but
// since #601 it is not in *code_change_paths either, so it skips every job but unit_tests.
//
// Static and heuristic, so it errs toward flagging: a code file is flagged when it contains a
// string literal naming a tracked document that could skip the heavy jobs AND a filesystem-read
// API. The scanned set is extension-driven — every tracked path whose extension one of the four
// read patterns below understands — which is why code under `docs/` and the agent trees #601 made
// first-class code are both in it. `!isDoc` is defence-in-depth rather than the selector: DOC_EXT
// and CODE_EXT are disjoint, so today it excludes nothing, and it is kept so that giving a document
// extension a reader pattern later cannot quietly pull documents into the reader set.
// The remaining blind spots are about how the PATH is written, not where the code lives: a path
// assembled only from variables or interpolation, a read API none of the four patterns names, and
// a directory scan, whose directory is resolved only as far as which HEAVY_JOB_TREES directory the
// file names in its code (below). Each flagged (file, document) pair needs a reviewed row in the
// baseline, or the document must move under a HEAVY_JOB_TREES directory. Stale rows fail too, so
// the baseline stays exact.
const CODE_EXT = /\.(?:[cm]?[jt]sx?|sh|rb|py)$/;
const isReaderCode = (p) => !isDoc(p) && CODE_EXT.test(p);
// The two classifiers hold document lists and the `.md` predicate as data; neither is a reader.
const READER_SELF = new Set(["ci/gitlab/test-docs-only-classification.mjs", "ci/gitlab/verify-audit-markers.sh"]);
const FS_READ = /\b(?:readFileSync|readFile|readFileAt|readdirSync|readdir|createReadStream|existsSync|statSync|openSync)\b/;
const SH_READ = /\b(?:cat|grep|sed|head|tail|diff|wc)\s/;
const RB_READ =
  /\b(?:File\.(?:read|readlines|binread|open|foreach|exists?\?)|IO\.(?:read|readlines|foreach|binread)|Pathname|YAML\.load_file|Dir\.(?:glob|entries|children)|Dir\[|open\()/;
const PY_READ = /\b(?:open\(|read_text\(|readlines\(|os\.listdir|os\.walk|os\.scandir|os\.path\.(?:exists|isfile)|glob\.glob|Path\()/;
// The language patterns are the only consult for their extension, so a miss there is total for the
// file — and shelling out reads a document just as well as a native API does, so SH_READ is OR'd in
// for every language rather than only for `.sh`.
const reads = (file, text) =>
  file.endsWith(".rb") ? RB_READ.test(text) || SH_READ.test(text)
  : file.endsWith(".py") ? PY_READ.test(text) || SH_READ.test(text)
  : FS_READ.test(text) || (file.endsWith(".sh") && SH_READ.test(text));
const MD_LITERAL = /(["'`])([^"'`\n$]*?\.md)\1/g;
const MD_SCAN = /endsWith\(\s*(["'`])\.md\1\s*\)|\\\.md\$\//g;

// A `.md` directory scan is harmless only while nothing under the directory it scans can skip the
// heavy jobs — which is NOT the same set as CODE_TREES. CODE_TREES answers "does this path need an
// audit marker" (D-395); the question here is "does this path run typecheck, lint, guards_build and
// the integration suites". `apps/main/content/help/` does, via apps/**/*. The three agent trees do
// not: #601 took them out of *code_change_paths, so an MR touching only `.claude/x.md` runs
// unit_tests and nothing else. Telling someone to move a document under `.claude/` would therefore
// REOPEN the hole for every non-unit job, so the "safe directory" notion — here and in the
// remediation text the guard prints — is this list, and the premise is machine-checked below rather
// than asserted in prose.
const HEAVY_JOB_TREES = ["apps/main/content/help/"];
for (const tree of HEAVY_JOB_TREES) {
  assert.ok(
    CODE_TREES.includes(tree),
    `${tree} is offered as a safe home for documents but is no longer a CODE_TREES entry, so moving one there would drop its audit requirement.`,
  );
  assert.ok(
    matched(`${tree}sample.md`),
    `${tree} is offered as a safe home for documents but is not matched by .code_change_rules, so a document moved there would still skip the heavy jobs.`,
  );
}

// A static scan cannot evaluate `resolve(__dirname, "..", "content", "help")`, so the row records
// whichever HEAVY_JOB_TREES directory the file spells out — as a quoted path, or as adjacent quoted
// path segments — and `<md-directory-scan:unresolved x…>` when it names none. Repointing a scan away
// from such a tree therefore CHANGES the row and fails the guard, instead of leaving a baselined row
// that no longer says anything about where the file reads.
//
// Three things make that binding hold rather than merely look like it holds:
//   - Resolution runs against COMMENT-STRIPPED source. Matching raw source let a prose line satisfy
//     the resolver on its own — `docs-loader.ts`'s JSDoc names the help tree in backticks — so
//     repointing the code changed nothing and the guard stayed green.
//   - The tree name is anchored by a quote or a `/`, or a longer sibling resolves to it:
//     `"apps/main/content/helpers"` would otherwise count as the help tree.
//   - The row carries how many `.md`-matching expressions the file holds, so adding a second scan
//     to an already-acknowledged file changes its row and forces the new one to be reviewed. A file
//     holding a help scan and a `docs/` scan is otherwise fully covered by the one safe row.
// It is still a heuristic: it proves the directory is named in the code, not that the scan uses it.
// Proximity was considered as a fourth binding and rejected. Measure a file as (line of its `.md`
// expression) − (line of the nearest directory-naming expression in COMMENT-STRIPPED source), and
// take the FARTHEST of its `.md` expressions, since a window has to keep every one of them
// resolving. The three real scan files then need:
//   56  apps/main/src/lib/help-ai/docs-loader.ts    — dirs :38/:39, scan :95
//   62  apps/main/scripts/sync-help-docs-to-rag.ts  — DOCS_DIR :34, scans :91 (57) and :96 (62)
//   81  scripts/check-help-screenshots.ts           — DOCS_DIR :26, scan :107
// 62 is sync's slug strip, not its readdir; its nearer scan is 57, and the distinction changes
// nothing because 81 binds either way — more than half of check-help-screenshots.ts, so any window
// loose enough to keep these is the whole file. Line numbers drift, hence the file names.
const HASH_COMMENT_LANG = /\.(?:sh|rb|py)$/;
// Keywords a regex literal may directly follow. Without them `return /['"]/` reads as division, the
// quote opens a string that runs to the next unrelated quote, and the comments it jumps over are
// never stripped — which is exactly how prose came to satisfy the resolver the first time.
const REGEX_KEYWORD = new Set(["return", "typeof", "case", "in", "of", "yield", "await", "new", "delete", "void", "do", "else", "instanceof"]);
const IDENT = /[A-Za-z0-9_$]/;
const stripComments = (file, text) => {
  const hash = HASH_COMMENT_LANG.test(file);
  const out = text.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " ";
  };
  const lineEnd = (from) => (text.indexOf("\n", from) === -1 ? text.length : text.indexOf("\n", from));
  let i = 0;
  let prev = "";
  let prevWord = "";
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      // A non-template literal cannot hold a raw newline, so one ends the scan. Regex detection
      // below is positional, and no enumeration of positions is complete, so a literal misread as
      // division still opens a string here — the bound caps that to its line, not to every comment
      // between it and the next unrelated quote.
      let j = i + 1;
      while (j < text.length && text[j] !== c && (c === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      i = j + 1;
      prev = c;
      prevWord = "";
      continue;
    }
    if (hash && c === "#") {
      const end = lineEnd(i);
      blank(i, end);
      i = end;
      continue;
    }
    if (!hash && c === "/" && text[i + 1] === "/") {
      const end = lineEnd(i);
      blank(i, end);
      i = end;
      continue;
    }
    if (!hash && c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close === -1 ? text.length : close + 2;
      blank(i, end);
      i = end;
      continue;
    }
    // A regex literal is skipped whole, or a quote inside a character class would open a string and
    // swallow the rest of the file. Position tells a literal from division: only an operator, an
    // opening bracket, or one of REGEX_KEYWORD can precede one.
    if (!hash && c === "/" && (/[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || REGEX_KEYWORD.has(prevWord))) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < text.length && text[j] !== "\n") {
        const d = text[j];
        if (d === "\\") { j += 2; continue; }
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) { closed = true; break; }
        j += 1;
      }
      if (closed) {
        i = j + 1;
        prev = "/";
        prevWord = "";
        continue;
      }
    }
    if (!/\s/.test(c)) prev = c;
    // `prevWord` is the identifier ending at the last non-space character, so whitespace carries it
    // (`return /re/`) while any other character clears it (`a / b` is division, not a literal).
    if (IDENT.test(c)) prevWord = IDENT.test(text[i - 1] ?? "") ? prevWord + c : c;
    else if (!/\s/.test(c)) prevWord = "";
    i += 1;
  }
  return out.join("");
};

const rxEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HEAVY_JOB_TREE_DIR = HEAVY_JOB_TREES.map((tree) => {
  const segments = tree.replace(/\/+$/, "").split("/");
  const alternatives = [`["'\`][^"'\`\\n]*${rxEscape(segments.join("/"))}(?:["'\`]|/)`];
  for (let n = Math.min(2, segments.length); n <= segments.length; n += 1) {
    alternatives.push(segments.slice(-n).map((s) => `["'\`]${rxEscape(s)}["'\`]`).join("\\s*,\\s*"));
  }
  return { dir: segments.join("/"), pattern: new RegExp(alternatives.join("|")) };
});
const scanRow = (code, count) => {
  const dirs = HEAVY_JOB_TREE_DIR.filter(({ pattern }) => pattern.test(code)).map(({ dir }) => dir);
  return `<md-directory-scan:${dirs.length ? dirs.join("+") : "unresolved"} x${count}>`;
};

// `docs` are the documents that can skip the heavy jobs; `all` is every tracked *.md, used only to
// decide whether a bare filename is unambiguous. Returns sorted "<code file> :: <document>" rows.
const findMarkdownReaders = (files, docs, all) => {
  const basenames = new Map();
  for (const d of all) basenames.set(path.basename(d), (basenames.get(path.basename(d)) ?? 0) + 1);
  const rows = new Set();
  for (const { file, text } of files) {
    if (!isReaderCode(file) || READER_SELF.has(file)) continue;
    if (!reads(file, text)) continue;
    // Only the directory scan reads stripped source. Literal and read-API detection stay on the raw
    // text: a mention in a comment there merely over-flags, which is the safe direction, and moving
    // them would silently drop reviewed baseline rows.
    const code = stripComments(file, text);
    const scans = [...code.matchAll(MD_SCAN)].length;
    if (scans) rows.add(`${file} :: ${scanRow(code, scans)}`);
    for (const [, , literal] of text.matchAll(MD_LITERAL)) {
      const name = path.basename(literal);
      for (const doc of docs) {
        const hit = literal.includes("/")
          ? doc === literal || doc.endsWith(`/${literal}`)
          : doc === literal || (path.basename(doc) === name && basenames.get(name) === 1);
        if (hit) rows.add(`${file} :: ${doc}`);
      }
    }
  }
  return [...rows].sort();
};

// The detector is only worth running if it provably fires, so it is exercised on every run
// against synthetic inputs rather than trusting that today's (acknowledged) result is non-vacuous.
{
  const docsFixture = ["docs/runbooks/triage.md", "MEMORY.md", "README.md"];
  const allFixture = [...docsFixture, "docs/other/README.md"];
  const probe = (file, text) => findMarkdownReaders([{ file, text }], docsFixture, allFixture);
  assert.deepEqual(probe("scripts/a.ts", 'readFileSync(join(root, "docs/runbooks/triage.md"))'), ["scripts/a.ts :: docs/runbooks/triage.md"], "detector missed a read of a full document path");
  assert.deepEqual(probe("tests/a.test.ts", 'readFileSync(join(root, "docs", "runbooks", "triage.md"))'), ["tests/a.test.ts :: docs/runbooks/triage.md"], "detector missed a read of a uniquely-named document built from path segments");
  assert.deepEqual(probe("ci/a.mjs", 'readFileSync("MEMORY.md")'), ["ci/a.mjs :: MEMORY.md"], "detector missed a read of a root document");
  assert.deepEqual(probe("apps/main/a.ts", 'readdirSync(dir).filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a scan naming no heavy-job tree must not resolve to one");
  assert.deepEqual(probe("apps/main/a.ts", 'readdirSync(join(root, "content", "help")).filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:apps/main/content/help x1>"], "a scan must record the HEAVY_JOB_TREES directory it names");
  assert.deepEqual(probe("apps/main/a.ts", 'readdirSync("apps/main/content/help").filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:apps/main/content/help x1>"], "a scan naming the tree as one quoted path must resolve too");
  assert.deepEqual(probe("apps/main/a.ts", 'readdirSync(join(root, "content", "guides")).filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "repointing a scan off a heavy-job tree must change its row");
  // The binding is only worth anything if PROSE cannot satisfy it. Both forms below are how the
  // three real scan files name the help tree in their headers; before comment-stripping, each one
  // resolved the row on its own and repointing the code left the guard green.
  assert.deepEqual(probe("apps/main/a.ts", '/**\n * Reads .md files from `apps/main/content/help/` at runtime.\n */\nreaddirSync(join(root, "content", "guides")).filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a JSDoc mention of the tree must not resolve a scan that no longer reads it");
  assert.deepEqual(probe("apps/main/a.ts", '// the docs (apps/main/content/help/*.md)\nreaddirSync(join(root, "content", "guides")).filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a line-comment mention of the tree must not resolve a scan that no longer reads it");
  // …and that the stripper actually REACHES those comments. A regex literal preceded by a keyword
  // rather than by punctuation was not recognised as one, so the quote inside its character class
  // opened a string that ran on until some later unrelated quote, and every comment in between
  // survived unstripped — the prose-satisfies-the-resolver defect again, from one ordinary line.
  assert.deepEqual(probe("apps/main/a.ts", 'const quoted = (s) => { return /[\'"]/.test(s); };\n/**\n * Reads .md files from `apps/main/content/help/` at runtime.\n */\nreaddirSync(join(root, "content", "guides")).filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a keyword-preceded regex literal must not open a string and leave the comments after it unstripped");
  // The same defect from the other side. That position test is an enumeration, and it omits a
  // condition's `)`, a `]` and a call's `()` — so these three lines still read as division. What
  // makes them harmless is the newline bound on the string scan, not a longer enumeration, and
  // each case below fails without it.
  const commentThenScan = '\n/**\n * Reads .md files from `apps/main/content/help/` at runtime.\n */\nreaddirSync(join(root, "content", "guides")).filter((f) => f.endsWith(".md"))';
  assert.deepEqual(probe("apps/main/a.ts", `if (x) /['"]/.test(s);${commentThenScan}`), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a regex literal after a condition's `)` must not open a string and leave the comments after it unstripped");
  assert.deepEqual(probe("apps/main/a.ts", `const r = arr[0]\n/['"]/.test(s);${commentThenScan}`), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a regex literal after `]` must not open a string and leave the comments after it unstripped");
  assert.deepEqual(probe("apps/main/a.ts", `const v = foo() /['"]/.test(s);${commentThenScan}`), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "a regex literal after a call's `()` must not open a string and leave the comments after it unstripped");
  assert.deepEqual(probe("apps/main/a.ts", 'readdirSync("apps/main/content/helpers").filter((f) => f.endsWith(".md"))'), ["apps/main/a.ts :: <md-directory-scan:unresolved x1>"], "the tree name needs a boundary, or a longer sibling directory resolves to it");
  assert.deepEqual(probe("apps/main/a.ts", 'readdirSync(join(root, "content", "help")).filter((f) => f.endsWith(".md")).map((f) => f.replace(/\\.md$/, ""))'), ["apps/main/a.ts :: <md-directory-scan:apps/main/content/help x2>"], "the row must count scans, or a second one is covered by the first one's acknowledgement");
  assert.deepEqual(probe("ci/a.sh", "cat docs/runbooks/triage.md"), [], "bare shell words are deliberately not literals");
  assert.deepEqual(probe("ci/a.sh", 'cat "docs/runbooks/triage.md"'), ["ci/a.sh :: docs/runbooks/triage.md"], "detector missed a quoted path read from shell");
  assert.deepEqual(probe("scripts/a.ts", 'readFileSync("README.md")'), ["scripts/a.ts :: README.md"], "an ambiguous bare name must still match the root document");
  assert.deepEqual(probe("scripts/a.ts", 'readFileSync("OTHER/README.md")'), [], "a bare name must not match a document in another directory");
  assert.deepEqual(probe("scripts/a.ts", 'const url = "docs/runbooks/triage.md"'), [], "a literal with no read API is not a reader");
  assert.deepEqual(probe("scripts/a.ts", "readFileSync(`${root}/docs/runbooks/triage.md`)"), [], "interpolated literals are a documented blind spot");
  assert.deepEqual(probe("ci/a.rb", 'File.read("MEMORY.md")'), ["ci/a.rb :: MEMORY.md"], "detector missed a Ruby read");
  assert.deepEqual(probe("scripts/a.py", 'open("MEMORY.md")'), ["scripts/a.py :: MEMORY.md"], "detector missed a Python read");
  assert.deepEqual(probe("ci/a.rb", 'URL = "MEMORY.md"'), [], "a Ruby literal with no read API is not a reader");
  assert.deepEqual(probe("ci/a.rb", 'YAML.load_file("MEMORY.md")'), ["ci/a.rb :: MEMORY.md"], "detector missed a Ruby read that is not File.*");
  assert.deepEqual(probe("ci/a.rb", 'raw = `cat "MEMORY.md"`'), ["ci/a.rb :: MEMORY.md"], "shelling out reads a document as well as a native API does");
  assert.deepEqual(probe("scripts/a.py", 'os.path.exists("MEMORY.md")'), ["scripts/a.py :: MEMORY.md"], "detector missed a Python existence check, which FS_READ counts for JS");
  assert.deepEqual(probe("docs/audit-service/a.mjs", 'readFileSync("MEMORY.md")'), ["docs/audit-service/a.mjs :: MEMORY.md"], "code under docs/ is code and is scanned");
  assert.deepEqual(probe(".claude/hooks/a.mjs", 'readFileSync("MEMORY.md")'), [".claude/hooks/a.mjs :: MEMORY.md"], "the agent trees are code (#601) and are scanned");
  assert.deepEqual(probe("docs/runbooks/a.md", 'readFileSync("MEMORY.md")'), [], "a document is not scanned as a reader");
}

const READER_BASELINE = "ci/gitlab/runtime-markdown-readers-baseline.txt";
// Agent-tree Markdown is in neither classifier's safe set: `isDoc` calls it code (D-395), and #601
// took it out of *code_change_paths, so an MR touching only `.claude/x.md` runs unit_tests and skips
// typecheck, lint, guards_build and every integration suite. Without this clause it is flagged by
// nothing and genuinely safe for nothing. It is folded in with the narrower guarantee that unit_tests
// — and only unit_tests — covers a reader of it, which is why the baseline rows for these say so.
const agentTreeDoc = (p) => AGENT_TREE_PREFIXES.some((t) => p.startsWith(t)) && /\.md$/i.test(p);
assert.ok(
  !isDoc(".claude/agents/sample.md") && !matched(".claude/agents/sample.md"),
  "Agent-tree Markdown is no longer the in-neither-set case this clause exists for; re-derive it before keeping the clause.",
);
const readers = findMarkdownReaders(
  tracked.filter(isReaderCode).map((file) => ({ file, text: read(file) })),
  tracked.filter((p) => /\.md$/i.test(p) && !matched(p) && (isDoc(p) || agentTreeDoc(p))),
  tracked.filter((p) => /\.md$/i.test(p)),
);
const acknowledged = read(READER_BASELINE)
  .split("\n")
  .filter((l) => l.trim() && !l.startsWith("#"))
  .sort();
const unacknowledged = readers.filter((r) => !acknowledged.includes(r));
assert.deepEqual(
  unacknowledged,
  [],
  `Code reads a Markdown document that a doc-only merge request would not run the heavy jobs for,\n` +
    `so an edit to it could break that code while the pipeline stays green. Either move the file\n` +
    `under one of HEAVY_JOB_TREES (${HEAVY_JOB_TREES.join(", ")}) — NOT the agent trees, which skip\n` +
    `every job but unit_tests — or, after review, add the row to\n` +
    `${READER_BASELINE}:\n  ` +
    unacknowledged.join("\n  "),
);
const stale = acknowledged.filter((r) => !readers.includes(r));
assert.deepEqual(stale, [], `${READER_BASELINE} has rows that no longer match any reader; remove them:\n  ${stale.join("\n  ")}`);

console.log(
  `OK: ${tracked.length} tracked paths classified; ${docs.length} documents trigger no heavy job, ` +
    `every code path is matched by .code_change_rules or unit_tests' agent-tree rule, the predicate matches ` +
    `verify-audit-markers.sh, memory_guard covers all three MEMORY files, and ${readers.length} Markdown readers are all acknowledged.`,
);
