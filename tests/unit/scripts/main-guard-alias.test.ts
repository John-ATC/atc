// #563: a script's "am I the entry point?" guard must survive being launched
// through a symlinked path. The old spelling-comparison guards silently exited 0
// without running the check, which turns a failing gate into a passing one.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isMainModule } from "../../../scripts/lib/is-main-module.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const scriptsDir = join(repoRoot, "scripts");
const tsx = join(repoRoot, "node_modules/.bin/tsx");

// No DB/provider credentials: the CLIs under test must reject on their own.
const cleanEnv = { PATH: process.env.PATH ?? "" };

let sandbox: string;
beforeAll(() => {
  // realpath: tmpdir() is /var/... on macOS, a symlink to /private/var/...
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "atc-main-guard-")));
});
afterAll(() => rmSync(sandbox, { force: true, recursive: true }));

function run(command: string, args: string[]) {
  return spawnSync(command, args, { encoding: "utf8", env: cleanEnv, timeout: 60_000 });
}

describe("isMainModule", () => {
  it("matches physical, file-symlink, and directory-symlink spellings; rejects others", () => {
    const dir = join(sandbox, "unit dir%20x");
    mkdirSync(join(dir, "real"), { recursive: true });
    const file = join(dir, "real", "m.mjs");
    writeFileSync(file, "");
    symlinkSync(join(dir, "real"), join(dir, "dirlink"));
    symlinkSync(file, join(dir, "filelink.mjs"));
    const url = pathToFileURL(file).href;

    expect(isMainModule(url, file)).toBe(true);
    expect(isMainModule(url, join(dir, "dirlink", "m.mjs"))).toBe(true);
    expect(isMainModule(url, join(dir, "filelink.mjs"))).toBe(true);
    expect(isMainModule(url, join(dir, "real", "other.mjs"))).toBe(false);
    expect(isMainModule(url, undefined as unknown as string)).toBe(false);
  });

  it("throws when it cannot resolve ITSELF, rather than reporting not-main", () => {
    // An unresolvable module is an unknown state. Returning false would skip the
    // CLI with exit 0 — the #563 failure direction, as the error path of its fix.
    const file = join(sandbox, "throws.mjs");
    writeFileSync(file, "");
    expect(() => isMainModule(pathToFileURL(join(sandbox, "absent", "gone.mjs")).href, file)).toThrow();
    // An unresolvable ENTRY path stays benign: it cannot be the running module.
    expect(isMainModule(pathToFileURL(file).href, join(sandbox, "absent", "gone.mjs"))).toBe(false);
  });

  it("matches across a /var vs /private/var style alias when the platform has one", ({ skip }) => {
    const file = join(sandbox, "p.mjs");
    writeFileSync(file, "");
    const url = pathToFileURL(file).href;
    // sandbox is already realpath'd; the non-realpath'd tmpdir spelling must still match.
    const alias = file.replace(realpathSync(tmpdir()), tmpdir());
    // Without an alias the replace is a no-op and the assertion below would exercise nothing (#623).
    if (alias === file) skip(`tmpdir() ${tmpdir()} has no realpath alias on ${process.platform}; nothing to exercise`);
    expect(isMainModule(url, alias)).toBe(true);
  });
});

describe("failure direction of the guard shapes (fixture)", () => {
  const body = (guard: string) =>
    `import { pathToFileURL } from "node:url";\nimport { isMainModule } from "./lib/is-main-module.mjs";\nvoid pathToFileURL; void isMainModule;\nif (${guard}) { console.log("RAN"); }\n`;

  function fixture(name: string, guard: string) {
    const real = join(sandbox, name, "real");
    mkdirSync(join(real, "lib"), { recursive: true });
    copyFileSync(join(scriptsDir, "lib/is-main-module.mjs"), join(real, "lib/is-main-module.mjs"));
    writeFileSync(join(real, "cli.mjs"), body(guard));
    symlinkSync(real, join(sandbox, name, "alias"));
    return {
      physical: join(real, "cli.mjs"),
      alias: join(sandbox, name, "alias", "cli.mjs"),
    };
  }

  it("OLD pathToFileURL guard exits 0 having run nothing when invoked via a directory alias", () => {
    const f = fixture("old", "process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href");
    expect(run("node", [f.physical]).stdout).toBe("RAN\n");
    const viaAlias = run("node", [f.alias]);
    expect(viaAlias.status).toBe(0);
    expect(viaAlias.stdout).toBe("");
  });

  it("NEW isMainModule guard runs exactly once via physical path and directory alias", () => {
    const f = fixture("new", "isMainModule(import.meta.url)");
    expect(run("node", [f.physical]).stdout).toBe("RAN\n");
    expect(run("node", [f.alias]).stdout).toBe("RAN\n");
  });
});

// DECISION (#623, criterion C): only four of the guarded CLIs are spawned through an alias. The
// spaced / %20 / file-symlink / renamed-alias spellings are exercised against the shared helper
// above, and "executes exactly once" for every other guard is held by the identical-call-shape
// assertion at the bottom of this file (every guard imports the one helper and spells
// `if (isMainModule(import.meta.url)) {` identically). Spawning all 52 CLIs per spelling would
// re-test one function 52 times and need each CLI's credentials stubbed; a guard that deviates
// from the shape fails the census, and a deviation in the helper fails the helper cases.
describe("production entry points through a directory alias", () => {
  let alias: string;
  beforeAll(() => {
    alias = join(sandbox, "repo-alias");
    symlinkSync(repoRoot, alias);
  });

  it("check-action-runtimes reports the violation (not a silent exit 0) via alias", () => {
    const real = join(sandbox, "ar", "real");
    mkdirSync(join(real, "scripts/lib"), { recursive: true });
    mkdirSync(join(real, ".github/workflows"), { recursive: true });
    copyFileSync(join(scriptsDir, "check-action-runtimes.mjs"), join(real, "scripts/check-action-runtimes.mjs"));
    copyFileSync(join(scriptsDir, "lib/is-main-module.mjs"), join(real, "scripts/lib/is-main-module.mjs"));
    writeFileSync(
      join(real, ".github/workflows/negative.yml"),
      "name: n\non: push\njobs:\n  check:\n    steps:\n      - uses: actions/checkout@v1\n",
    );
    symlinkSync(real, join(sandbox, "ar", "alias"));

    for (const base of [real, join(sandbox, "ar", "alias")]) {
      const result = run("node", [join(base, "scripts/check-action-runtimes.mjs")]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("actions/checkout@v1 must use actions/checkout@v7");
    }
  });

  it("check-node-runtime produces its runtime verdict via alias", () => {
    const result = run("node", [join(alias, "scripts/check-node-runtime.mjs")]);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toMatch(/Node\.js .*(satisfies the required|is required; found)/);
    // Verdict and exit status must agree: a guard that runs but can no longer
    // fail the build reads identically on stdout alone.
    expect(result.status).toBe(output.includes("satisfies the required") ? 0 : 1);
  });

  it("check-critical-rag-db rejects (does not silently pass) via alias", () => {
    const result = run(tsx, [join(alias, "scripts/check-critical-rag-db.ts")]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("CRITICAL_DB_OUTPUT or GITHUB_OUTPUT is required");
  });

  it("grants-snapshot-diff rejects an unconfigured run via alias", () => {
    const result = run(tsx, [join(alias, "scripts/grants-snapshot-diff.ts")]);
    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain("No targets checked");
  });
});

describe("every script entry guard uses the shared realpath helper", () => {
  // Recursive pre-emptively, not because it pays today: every entry point in the
  // tree is top-level, and the 17 nested files (scripts/lib/, scripts/eval/,
  // scripts/help-screenshots/) hold no guard of any kind. Recursing costs nothing
  // and censuses a future nested CLI on the day it lands.
  function scriptFiles(dir: string, prefix = ""): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? scriptFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
        : /\.(ts|mjs)$/.test(entry.name)
          ? [`${prefix}${entry.name}`]
          : [],
    );
  }
  const files = scriptFiles(scriptsDir);
  const source = (f: string) => readFileSync(join(scriptsDir, f), "utf8");

  // Statement-sized chunks, comments removed. Line comments are stripped FIRST,
  // and that order is load-bearing: a `/*` inside a `//` comment — the glob
  // `api/**` at check-permission-matrix.ts:4, say — otherwise pairs with the
  // `*/` that closes the next real block comment, and the block stripper
  // deletes every LIVE line between them. Five files in this tree hold such a
  // span; the worst swallows 2,841 of check-mocked-tenant-tests.ts's 7,149
  // lines, and a hand-rolled guard landing inside one would be invisible to the
  // offender test below. Stripping line comments first means a `/*` inside one
  // can never open a span. (No guard sits in a swallowed span today — the flip
  // leaves the census at the same 52 guards and the same empty offender set.)
  // A `/*` inside a STRING LITERAL still opens one, and that residual is not
  // fixed here: three spans swallow 25 live lines, all of them from
  // `startsWith("/*", index)` comment scanners — check-ledger-objects.ts:108
  // and check-mocked-tenant-tests.ts:131 and :187. None holds a guard token
  // today, which is exactly the status the `//`-borne case had before it was
  // fixed. Closing it needs a real tokenizer, so it is recorded rather than
  // repaired, for the same reason the residual note below exists.
  // Line comments are stripped only where they START a line: truncating at a
  // mid-line `//` would eat `file://${process.argv[1]}` and hide the exact
  // shape this census exists to catch. Splitting on `;{}` is what makes
  // indented, `else if`, multi-line and const-hoisted guards all collapse to
  // one chunk.
  function statements(src: string): string[] {
    return src
      .replace(/^[ \t]*\/\/.*$/gm, " ")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .split(/[;{}]/);
  }

  // No legitimate non-guard use: presence anywhere is an entry-point decision.
  const ENTRY_ONLY = /require\.main|process\.mainModule|import\.meta\.filename/;
  // These two DO have honest non-guard uses — `new URL(…, import.meta.url)`, a
  // usage banner printing process.argv[1], the helper's own default parameter —
  // so they only count inside a statement that also compares or combines. Those
  // uses are tolerated only while they stay alone in their statement: a banner
  // written `const script = process.argv[1] || "unknown";`, or an
  // `existsSync(new URL("../x", import.meta.url)) && flag`, carries a COMPARISON
  // token and trips the census. No such shape is in the tree today, so this
  // costs nothing now — but a future one fails here, and the fix is to hoist the
  // non-guard use into a statement of its own, not to loosen the predicate.
  const SELF_SPELLING = /argv\[1\]|import\.meta\.url/;
  // String methods are listed because a guard needs no equality operator at all:
  //   if (path.resolve(process.argv[1]).includes("check-serial-await-in-loop"))
  // is this repo's own pre-fix guard (origin/dev's check-serial-await-in-loop.ts
  // :337) with the leading `process.argv[1] &&` dropped — and the helper makes
  // that truthiness check redundant (is-main-module.mjs:19 already returns false
  // on a missing entry path), so an author tidying a revert arrives at exactly
  // that shape. The same widening covers `import.meta.url.endsWith(argv[1])`.
  const COMPARISON = /==|!=|&&|\|\||\.(includes|endsWith|startsWith|match)\(/;
  const HELPER_CALL = /isMainModule\(import\.meta\.url\)/;

  // A hand-rolled entry check of any shape: the #563 regression, pre-fix.
  const spellingCompare = (chunk: string) =>
    ENTRY_ONLY.test(chunk) || (SELF_SPELLING.test(chunk) && COMPARISON.test(chunk));

  // Known residual, recorded here so the next reader does not take this census
  // for airtight. A guard that hoists BOTH sides into locals —
  //   const SELF = fileURLToPath(import.meta.url);
  //   const ENTRY = path.resolve(process.argv[1]);
  //   if (ENTRY === SELF) { main(); }
  // — is invisible to any token predicate: the comparing statement holds neither
  // spelling. Chunking is what costs the detection; a whole-file regex would see
  // it, but on this tree the same predicate run without the statement split
  // flags 49 of the 82 files, every one a false positive, since the chunked
  // census reports none, because `new URL(…, import.meta.url)` and a `==`
  // anywhere in the file are enough. 14 of those 49 are not even guarded
  // scripts. Comment-stripping does not change that 49/14: the
  // order flip means a `//`-borne `/*` can no longer swallow
  // check-permission-matrix.ts:22, which is live code. That is the trade.
  // It is nearer than exotic: funes-memory.ts:19 already hoists one side into
  // SCRIPT_PATH, so the second hoist is one ordinary refactor away. Only the
  // exact `toBe(52)` below covers it, and only in the revert direction — a
  // script leaving `guarded` drops the count. Even that leaks: one MR that adds
  // a properly-guarded script (+1) and reverts another to the hoisted shape
  // (-1) nets 52 and passes. A NEW script that arrives already hand-rolled in
  // this shape is not detected by anything here.

  // Chunked like every other predicate in this census, so that the
  // `hasMainBlock ⊇ guarded` relation below is structural rather than
  // incidental. Against raw source they are different populations: a file whose
  // only `isMainModule(import.meta.url)` sits on a commented-out line enters
  // `guarded` (the raw text matches) but not `hasMainBlock` (whole-line comments
  // are stripped from the chunks), and the delta assertion then reads backwards.
  const guarded = files.filter((f) => statements(source(f)).some((chunk) => HELPER_CALL.test(chunk)));

  // Pinned against fixture strings, not the tree. Every tree-wide assertion
  // below reports `[]` on a tree holding no offender, so all of them stay green
  // under any predicate at least as narrow as the equality-only one this
  // widened to replace — and equally green with either ARM of `spellingCompare`
  // deleted outright. These fixtures are the only thing holding the predicate
  // up, so they must cover both arms and each token the widening turns on. The
  // first five COMPARISON lines carry no equality or boolean operator at all,
  // which is exactly what makes the widening load-bearing; the sixth is the
  // bare pre-fix shape and the only line here pinning `==`; the three
  // ENTRY_ONLY lines carry neither `argv[1]` nor `import.meta.url`, so they
  // reach `true` through that arm alone. Measured, not assumed: dropping any
  // one of `require.main`, `process.mainModule`, `import.meta.filename`, `==`,
  // `.includes(`, `.endsWith(`, `.startsWith(`, `.match(` or `||` flips at
  // least one assertion in this test true→false. `.endsWith(` is the only
  // token pinned by two lines rather than one; the two that no line pins are
  // named at the `==` fixture below.
  it("spellingCompare matches every known hand-rolled guard shape and nothing adjacent", () => {
    const handRolled = [
      // origin/dev's own pre-fix guard (check-serial-await-in-loop.ts:337) with
      // the leading `process.argv[1] &&` dropped — the helper already returns
      // false on a missing entry path, so a tidying author lands exactly here.
      'if (path.resolve(process.argv[1]).includes("check-serial-await-in-loop"))',
      "if (import.meta.url.endsWith(process.argv[1]))",
      'if (process.argv[1]?.endsWith("check-node-runtime.mjs"))',
      "if (import.meta.url.match(/check-node-runtime\\.mjs$/))",
      'if (basename(process.argv[1]).startsWith("check-"))',
      // The canonical pre-fix shape — the OLD-guard fixture above, minus its
      // leading `process.argv[1] &&`. Bare like that, `==` is the only
      // COMPARISON token it carries, which makes it the one line pinning that
      // token. (`||` is pinned by the hoisted-banner assertion below.) Two
      // tokens stay unpinned on purpose: `!=` is unpinned here because `!==`
      // already contains `==`; only a LOOSE `!=` is uniquely its, a real but
      // vanishingly narrow gap. `&&` earns its COMPARISON place through the
      // tolerated false positive in the SELF_SPELLING note, not through detection.
      "if (import.meta.url === pathToFileURL(process.argv[1]).href)",
      // ENTRY_ONLY arm. Not hypothetical: the first is verbatim origin/dev's
      // load-fixtures.ts:158, the shape this MR converted. The second is its
      // deprecated-API sibling. Written brace-free like every line above
      // because `statements` splits on `{` — a real chunk never contains one.
      "if (require.main === module)",
      "if (process.mainModule === module)",
      // Pins `import.meta.filename`. Not hypothetical either: origin/dev spells
      // it at enumerate-api-routes.ts:91, but paired with `argv[1]`, so
      // COMPARISON caught that one anyway. Only this one-side-hoisted shape,
      // carrying neither SELF_SPELLING token, needs the ENTRY_ONLY arm.
      "if (import.meta.filename === SCRIPT_PATH)",
    ];
    for (const chunk of handRolled) {
      expect(spellingCompare(chunk), chunk).toBe(true);
    }

    const benign = [
      'const schema = new URL("../x", import.meta.url)',
      'console.error("usage: " + process.argv[1] + " <file>")',
    ];
    for (const chunk of benign) {
      expect(spellingCompare(chunk), chunk).toBe(false);
    }

    // Deliberately NOT in the benign list. A banner that hoists its default into
    // the same statement carries `||`, so the census flags it. Asserted so the
    // tolerated false positive is a recorded choice rather than a surprise to
    // whoever first hits it: the fix is to split the statement (see the
    // SELF_SPELLING note above), never to loosen the predicate.
    const hoistedBanner = 'const script = process.argv[1] || "unknown"';
    expect(spellingCompare(hoistedBanner), hoistedBanner).toBe(true);
  });

  it("no script decides it is the entry point by comparing path spellings", () => {
    // This is where the detection actually lives: every hand-rolled shape the
    // census catches, it catches via `spellingCompare` here. The set assertion
    // in the next test is NOT a second net for it (see there) — widen
    // COMPARISON, don't narrow this.
    const offenders = files.filter((f) => statements(source(f)).some(spellingCompare));
    expect(offenders).toEqual([]);
  });

  it("no known-shape entry decision escapes the helper, and the guard count is exact", () => {
    // Names the reverted file instead of only failing a count. It adds no
    // detection power over the offender test above, and must not be mistaken for
    // its backstop: `statements` only deletes text, it never splices a match
    // into existence, so membership in this delta requires a spellingCompare
    // chunk — which is exactly the offender set. The containment is one-way in
    // general: a file that is BOTH guarded and hand-rolled fails the offender
    // test while leaving this delta empty. Across the round-4 mutation matrix
    // the two failed together only because no mutation produced such a file —
    // do not read that coincidence as an equivalence.
    const hasMainBlock = files.filter((f) =>
      statements(source(f)).some((chunk) => HELPER_CALL.test(chunk) || spellingCompare(chunk)),
    );
    expect(hasMainBlock.filter((f) => !guarded.includes(f))).toEqual([]);
    // Exact, not a floor. This is the only assertion that covers the residual
    // class documented above — a guard spelled with none of the known tokens —
    // and `>=` would go slack the moment a 37th guard lands, invisibly, at
    // exactly the moment nobody is reading this file. A new entry point has to
    // bump this number deliberately.
    expect(guarded.length, "a new entry point landed — bump this deliberately").toBe(52);
  });

  it("every guard imports the shared helper and spells the call identically", () => {
    for (const f of guarded) {
      const src = source(f);
      // `./lib/…` is the only depth in use; `[./]*` is pre-emptive, for a nested
      // entry point that would reach the same shared helper via `../`.
      expect(src, f).toMatch(/from "\.[./]*lib\/is-main-module\.mjs"/);
      expect(src, f).toMatch(/^if \(isMainModule\(import\.meta\.url\)\) \{$/m);
    }
  });

  it("census document lists every script exactly once, guarded or not (#623)", () => {
    const doc = readFileSync(join(repoRoot, "docs/testing/script-entry-census.md"), "utf8");
    const rows = [...doc.matchAll(/^\| `scripts\/([^`]+)` \|/gm)].map((m) => m[1]).sort();
    expect(rows).toEqual([...files].sort());
  });

  it("census classification of each script matches whether the file is actually guarded (#623)", () => {
    const doc = readFileSync(join(repoRoot, "docs/testing/script-entry-census.md"), "utf8");
    const claimed = new Map(
      [...doc.matchAll(/^\| `scripts\/([^`]+)` \| ([^|]+) \|/gm)].map((m) => [m[1], m[2]] as const),
    );
    for (const f of files) {
      const classification = claimed.get(f) ?? "";
      expect(classification.includes("(guarded"), `${f} is ${guarded.includes(f) ? "guarded" : "not guarded"} but the census says "${classification.trim()}"`).toBe(guarded.includes(f));
    }
  });
});
