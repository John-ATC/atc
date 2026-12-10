import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

// Time-bomb guard (#607). #556 was a nightly failure with no diff to blame:
// a fixture pinned `provider_first_attempt_at` to an absolute ISO literal and
// the handler's 23h replay window (PROVIDER_REPLAY_CUTOFF_MS) silently
// expired once wall-clock passed it. No changed file means PR CI never ran
// the test; only the calendar tripped it.
//
// Rule: an apps/main test file that contains an absolute ISO timestamp literal
// (any year; "", '' or `` quoting; Z or +hh:mm offset) AND references a
// window/cutoff/expiry identifier must either
//   - pin the date with vi.setSystemTime(...) or vi.useFakeTimers({ now: ... })
//     (a mention in a comment does not count; a bare vi.useFakeTimers() does
//     not pin anything, Date.now() keeps following the real calendar), or
//   - annotate each literal with `// timebomb-audited: <why it is inert>` on
//     the same line or alone on the line directly above, or
//   - match AUDITED_BASELINE below: the literals the 2026-12 audit of the
//     original 34 candidate files classified inert (re-run with the clock
//     shifted to 2030-01-01, all 399 of their tests still passed).
// Prefer relative fixtures (`new Date(Date.now() - n)`) over the escape hatches.
// Known limit: the tokenizer is not a JS parser, so a regex literal holding a
// quote or `//` on the same line as a timestamp can misalign it.

const TEST_ROOT = path.resolve(__dirname, "../../../apps/main/test");
const ISO_TS = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)/g;
const WINDOW_IDENT = /CUTOFF|_WINDOW|EXPIR|REPLAY|_MS\b|staleness/i;
// vi.useFakeTimers() alone starts the fake clock at the real current time, so
// only an explicit date (setSystemTime, or the `now` option) pins anything.
const CLOCK_PINNED = /\bvi\.setSystemTime\s*\(|\bvi\.useFakeTimers\s*\(\s*\{[^}]*\bnow\s*:/;
const AUDITED_MARKER = /timebomb-audited:\s*\S/;
// A string/template literal or a comment, whichever starts first, so that a
// quote inside a comment or `//` inside a string is never misread.
const TOKEN =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

// Audited literals per file (path relative to apps/main/test) with their
// occurrence counts. Shrink-only: a new literal in a listed file fails the
// guard exactly like one in an unlisted file; make the fixture relative
// instead of adding to this list. The stale-entry test forces it to shrink as
// fixtures are fixed, and the ceiling is the sum of the list, so a freed slot
// cannot be refilled.
const AUDITED_BASELINE: Record<string, Record<string, number>> = {
  "integration/memory/extract-memory.test.ts": { "2026-05-28T00:00:00Z": 1 },
  "unit/ai/batch-reconcile.test.ts": { "2026-07-01T00:00:00Z": 9 },
  "unit/api/forum-messages-post-gate.test.ts": { "2025-11-01T00:00:00Z": 1 },
  "unit/api/groups-invite-forum-route.test.ts": { "2025-11-01T00:00:00Z": 1, "2026-06-01T00:00:00Z": 1 },
  "unit/api/groups-invite-token-route.test.ts": { "2026-01-01T00:00:00Z": 1, "2026-06-30T10:00:00Z": 2 },
  "unit/auth/assert-permission-bearer.test.ts": { "2026-06-01T00:00:00Z": 1 },
  "unit/auth/assert-permission-pat.test.ts": { "2026-06-01T00:00:00Z": 2 },
  "unit/auth/consent-pending-gate.test.ts": { "2026-05-01T00:00:00Z": 3 },
  "unit/auth/me-and-signout.test.ts": { "2026-05-30T00:00:00Z": 1 },
  "unit/auth/signup-complete.test.ts": { "2026-05-31T10:00:00.000Z": 1 },
  "unit/auth/transfer-session.test.ts": { "2026-05-28T10:00:00Z": 3, "2026-05-28T10:05:00Z": 1, "2026-05-28T10:10:00Z": 1, "2026-05-28T10:15:00Z": 2, "2026-05-29T00:00:00Z": 3, "2026-05-30T00:00:00.000Z": 1 },
  "unit/billing/payment-state.test.ts": { "2026-06-01T12:00:00Z": 1 },
  "unit/email/send.test.ts": { "2026-08-31T12:00:00.000Z": 1, "2026-08-31T12:00:01.000Z": 1, "2026-09-01T04:00:00.000Z": 1 },
  "unit/groups/invitation-token-checks.test.ts": { "2026-01-01T00:00:00Z": 1 },
  "unit/inngest/extract-memory-consumer.test.ts": { "2026-05-28T07:00:00Z": 1, "2026-05-28T08:00:00Z": 1 },
  "unit/inngest/onboarding-stale-suspend.test.ts": { "2026-04-01T00:00:00Z": 4 },
  "unit/inngest/precruise-batch-result.test.ts": { "2026-08-31T22:00:00.000Z": 4, "2026-09-01T04:00:00.000Z": 1 },
  "unit/inngest/precruise-duplicate-race.test.ts": { "2026-08-31T22:00:00.000Z": 5, "2026-09-01T04:00:00.000Z": 1 },
  "unit/inngest/rag-cost-reconcile.test.ts": { "2026-05-30T20:00:00Z": 1, "2026-06-01T00:00:00.000Z": 1, "2026-06-01T00:00:00Z": 7, "2026-06-02T03:00:00.000Z": 1 },
  "unit/inngest/transfer-finalize.test.ts": { "2026-07-09T00:00:00.000Z": 1, "2026-07-09T05:00:00.000Z": 2 },
  "unit/legal/consent.test.ts": { "2026-01-01T00:00:00Z": 1, "2026-02-01T00:00:00Z": 1 },
  "unit/pricing/mock-pricing-data-source.test.ts": { "2025-01-01T00:00:00Z": 1, "2026-05-01T00:00:00Z": 1 },
  "unit/pricing/pricing-cache.test.ts": { "2026-08-14T10:00:00.000Z": 1, "2026-08-14T12:00:00.000Z": 1 },
  "unit/quotes/accept-disclosure-failclosed.test.ts": { "2026-05-30T12:00:00Z": 1 },
  "unit/quotes/accept-snapshot-immutability.test.ts": { "2026-05-30T12:00:00Z": 1 },
  "unit/quotes/build-render-input.test.ts": { "2026-05-30T12:00:00Z": 1 },
  "unit/quotes/kind-resolver.test.ts": { "2026-05-22T12:00:00Z": 6 },
  "unit/quotes/list-route.test.ts": { "2026-06-01T00:00:00Z": 1, "2026-06-02T00:00:00Z": 4 },
  "unit/quotes/options-route.test.ts": { "2026-01-01T00:00:00.000Z": 1 },
  "unit/quotes/render-consistency.test.ts": { "2026-05-22T10:00:00Z": 1, "2026-05-22T11:00:00Z": 2 },
  "unit/quotes/render-pdf.test.ts": { "2026-05-22T10:00:00Z": 1, "2026-05-22T11:00:00Z": 1 },
  "unit/rag-ingest/pii-quarantine-aggregator.test.ts": { "2026-05-22T12:00:00Z": 5, "2026-05-22T20:00:00Z": 1, "2026-05-22T23:00:00Z": 3, "2026-05-23T13:00:00Z": 2, "2026-06-10T13:00:00Z": 1 },
  "unit/stripe/webhook-handler-branches.test.ts": { "2026-01-01T00:00:00Z": 4 },
  "unit/user/consent-data-routes.test.ts": { "2026-01-01T00:00:00Z": 1 },
};
// Must equal the sum above: lower it when an entry shrinks, so the freed slot
// cannot be refilled, and raising it is a visible edit a reviewer will question.
const BASELINE_TOTAL = 113;

// Absolute timestamp literals in `src` that nothing excuses. Empty when the
// file does not reference a window identifier or pins the clock for real.
function unauditedLiterals(src: string): string[] {
  const lineAt = (index: number) => src.slice(0, index).split("\n").length;
  const code: string[] = [];
  const literals: { value: string; line: number }[] = [];
  const markers: { endLine: number; ownLine: boolean }[] = [];
  let last = 0;
  for (const tok of src.matchAll(TOKEN)) {
    const start = tok.index!;
    code.push(src.slice(last, start));
    last = start + tok[0].length;
    if (tok[0].startsWith("/")) {
      if (AUDITED_MARKER.test(tok[0])) {
        const lineStart = src.lastIndexOf("\n", start - 1) + 1;
        markers.push({ endLine: lineAt(last - 1), ownLine: src.slice(lineStart, start).trim() === "" });
      }
      continue;
    }
    code.push(tok[0]);
    for (const m of tok[0].matchAll(ISO_TS)) literals.push({ value: m[0], line: lineAt(start + m.index!) });
  }
  code.push(src.slice(last));
  if (!WINDOW_IDENT.test(src) || CLOCK_PINNED.test(code.join(""))) return [];
  return literals
    .filter((l) => !markers.some((m) => m.endLine === l.line || (m.ownLine && m.endLine === l.line - 1)))
    .map((l) => l.value);
}

function tally(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  return counts;
}

function diffBaseline(
  actual: Record<string, Record<string, number>>,
  baseline: Record<string, Record<string, number>>,
): { added: string[]; stale: string[] } {
  const added: string[] = [];
  const stale: string[] = [];
  for (const file of new Set([...Object.keys(actual), ...Object.keys(baseline)])) {
    const have = actual[file] ?? {};
    const audited = baseline[file] ?? {};
    for (const lit of new Set([...Object.keys(have), ...Object.keys(audited)])) {
      const delta = (have[lit] ?? 0) - (audited[lit] ?? 0);
      if (delta > 0) added.push(`${file}: ${lit} x${delta}`);
      if (delta < 0) stale.push(`${file}: ${lit} x${-delta}`);
    }
  }
  return { added, stale };
}

function walk(dir: string, out: string[]): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") walk(full, out);
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("test time-bomb guard (#607)", () => {
  const actual: Record<string, Record<string, number>> = {};
  for (const file of walk(TEST_ROOT, [])) {
    const literals = unauditedLiterals(fs.readFileSync(file, "utf8"));
    if (literals.length > 0) actual[path.relative(TEST_ROOT, file).split(path.sep).join("/")] = tally(literals);
  }
  const { added, stale } = diffBaseline(actual, AUDITED_BASELINE);

  it("flags no absolute timestamp beyond the audited baseline in a file that references a window/cutoff identifier", () => {
    expect(
      added,
      "New absolute timestamp literal in a file that references a window/cutoff/expiry constant: " +
        "make the fixture relative to Date.now(), pin the clock with vi.setSystemTime, " +
        "or add `// timebomb-audited: <reason>` on or above the literal. See #607 / #556.",
    ).toEqual([]);
  });

  it("keeps the audited baseline shrink-only (no stale entries, no growth)", () => {
    expect(stale, "Remove these from AUDITED_BASELINE; they no longer match.").toEqual([]);
    const total = Object.values(AUDITED_BASELINE).reduce((n, c) => n + Object.values(c).reduce((a, b) => a + b, 0), 0);
    expect(total, "AUDITED_BASELINE must equal BASELINE_TOTAL and never grow: fix the fixture instead.").toBe(BASELINE_TOTAL);
  });

  describe("detector", () => {
    const WINDOW = "const REPLAY_CUTOFF_MS = 1;\n";

    it("detects the #556 shape and ignores files with no window identifier", () => {
      expect(unauditedLiterals(`${WINDOW}x = "2026-08-31T22:00:00.100Z";`)).toEqual(["2026-08-31T22:00:00.100Z"]);
      expect(unauditedLiterals('x = "2026-08-31T22:00:00.100Z";')).toEqual([]);
      expect(unauditedLiterals(`${WINDOW}x = new Date(Date.now() - 1).toISOString();`)).toEqual([]);
    });

    it("matches single-quoted, template and numeric-offset timestamps in any year", () => {
      expect(unauditedLiterals(`${WINDOW}a = '2026-08-31T22:00:00Z'; b = \`2031-01-01T00:00:00.5Z\`;`)).toHaveLength(2);
      expect(unauditedLiterals(`${WINDOW}a = "2026-08-31T22:00:00+00:00"; b = "2026-08-31T22:00-0500";`)).toHaveLength(2);
      expect(unauditedLiterals(`${WINDOW}a = "2074-08-31T22:00:00Z";`)).toHaveLength(1);
      expect(unauditedLiterals(`${WINDOW}a = '{"at":"2026-08-31T22:00:00Z"}';`)).toHaveLength(1);
    });

    it("ignores a timestamp that only appears in a comment", () => {
      expect(unauditedLiterals(`${WINDOW}// was "2026-08-31T22:00:00Z"\n/* '2026-08-31T22:00:00Z' */`)).toEqual([]);
    });

    it("exempts a file only for a real fake-timer call, not a mention in a comment", () => {
      const lit = 'x = "2026-08-31T22:00:00Z";';
      expect(unauditedLiterals(`${WINDOW}vi.setSystemTime(1);\n${lit}`)).toEqual([]);
      expect(unauditedLiterals(`${WINDOW}vi.useFakeTimers({ now: new Date(1) });\n${lit}`)).toEqual([]);
      expect(unauditedLiterals(`${WINDOW}vi.useFakeTimers({ toFake: ["Date"], now: 1 });\n${lit}`)).toEqual([]);
      expect(unauditedLiterals(`${WINDOW}// TODO vi.setSystemTime(1)\n${lit}`)).toHaveLength(1);
      expect(unauditedLiterals(`${WINDOW}/* vi.useFakeTimers() */\n${lit}`)).toHaveLength(1);
      expect(unauditedLiterals(`${WINDOW}${lit} // not vi.useFakeTimers() yet`)).toHaveLength(1);
    });

    it("does not treat a bare vi.useFakeTimers() as pinning the date (Date.now() still follows the calendar)", () => {
      const lit = 'x = "2026-08-31T22:00:00Z";';
      expect(unauditedLiterals(`${WINDOW}vi.useFakeTimers();\n${lit}`)).toHaveLength(1);
      expect(unauditedLiterals(`${WINDOW}vi.useFakeTimers({ toFake: ["Date"] });\n${lit}`)).toHaveLength(1);
      expect(unauditedLiterals(`${WINDOW}vi.useFakeTimers({ shouldAdvanceTime: true });\n${lit}`)).toHaveLength(1);
    });

    it("scopes a timebomb-audited marker to the line it annotates", () => {
      const a = '"2026-01-01T00:00:00Z"';
      const b = '"2026-02-02T00:00:00Z"';
      expect(unauditedLiterals(`${WINDOW}x = ${a}; // timebomb-audited: inert\ny = ${b};`)).toEqual([b.slice(1, -1)]);
      expect(unauditedLiterals(`${WINDOW}// timebomb-audited: inert\nx = ${a};\ny = ${b};`)).toEqual([b.slice(1, -1)]);
      expect(unauditedLiterals(`${WINDOW}x = ${a};\n\n// timebomb-audited: inert\n\ny = ${b};`)).toEqual([
        a.slice(1, -1),
        b.slice(1, -1),
      ]);
      expect(unauditedLiterals(`${WINDOW}x = ${a}; // timebomb-audited: inert\ny = ${b};`)).toHaveLength(1);
    });

    it("requires a reason after the marker and ignores one inside a string", () => {
      expect(unauditedLiterals(`${WINDOW}x = "2026-01-01T00:00:00Z"; // timebomb-audited:`)).toHaveLength(1);
      expect(unauditedLiterals(`${WINDOW}s = "timebomb-audited: x"; x = "2026-01-01T00:00:00Z";`)).toHaveLength(1);
    });

    it("compares per literal, so a new literal in an already-baselined file is added", () => {
      const baseline = { "a.test.ts": { "2026-01-01T00:00:00Z": 2 } };
      expect(diffBaseline({ "a.test.ts": { "2026-01-01T00:00:00Z": 2 } }, baseline)).toEqual({ added: [], stale: [] });
      expect(diffBaseline({ "a.test.ts": { "2026-01-01T00:00:00Z": 3 } }, baseline).added).toHaveLength(1);
      expect(diffBaseline({ "a.test.ts": { "2026-01-01T00:00:00Z": 2, "2026-03-03T00:00:00Z": 1 } }, baseline).added).toHaveLength(1);
      expect(diffBaseline({ "b.test.ts": { "2026-01-01T00:00:00Z": 1 } }, baseline).added).toHaveLength(1);
    });

    it("reports a baseline entry whose literal was removed as stale", () => {
      const baseline = { "a.test.ts": { "2026-01-01T00:00:00Z": 2 } };
      expect(diffBaseline({ "a.test.ts": { "2026-01-01T00:00:00Z": 1 } }, baseline).stale).toHaveLength(1);
      expect(diffBaseline({}, baseline).stale).toHaveLength(1);
    });
  });
});
