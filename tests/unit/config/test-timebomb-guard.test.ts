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
// (2025-2029) AND references a window/cutoff/expiry identifier must either
//   - pin the clock (vi.setSystemTime / vi.useFakeTimers), or
//   - carry a `// timebomb-audited: <why the literal is inert>` comment, or
//   - be in AUDITED_BASELINE below (the 2026-12 audit of the original 34
//     candidates; every one was classified inert, and re-run with the clock
//     shifted to 2030-01-01 all 399 of their tests still passed).
// Prefer relative fixtures (`new Date(Date.now() - n)`) over the escape hatches.

const TEST_ROOT = path.resolve(__dirname, "../../../apps/main/test");
const ABSOLUTE_TS = /"20(2[5-9])-[0-9]{2}-[0-9]{2}T[0-9:.]+Z"/;
const WINDOW_IDENT = /CUTOFF|_WINDOW|EXPIR|REPLAY|_MS\b|staleness/i;
const CLOCK_PINNED = /vi\.setSystemTime|vi\.useFakeTimers/;
const AUDITED_MARKER = /timebomb-audited:/;

// Paths relative to apps/main/test. Shrink-only: do not add entries, make the
// fixture relative instead.
const AUDITED_BASELINE = new Set<string>([
  "integration/memory/extract-memory.test.ts",
  "unit/ai/batch-reconcile.test.ts",
  "unit/user/consent-data-routes.test.ts",
  "unit/auth/me-and-signout.test.ts",
  "unit/auth/consent-pending-gate.test.ts",
  "unit/auth/assert-permission-pat.test.ts",
  "unit/auth/assert-permission-bearer.test.ts",
  "unit/auth/signup-complete.test.ts",
  "unit/auth/transfer-session.test.ts",
  "unit/quotes/list-route.test.ts",
  "unit/quotes/options-route.test.ts",
  "unit/quotes/build-render-input.test.ts",
  "unit/quotes/render-pdf.test.ts",
  "unit/quotes/kind-resolver.test.ts",
  "unit/quotes/accept-disclosure-failclosed.test.ts",
  "unit/quotes/accept-snapshot-immutability.test.ts",
  "unit/quotes/render-consistency.test.ts",
  "unit/legal/consent.test.ts",
  "unit/api/groups-invite-forum-route.test.ts",
  "unit/api/forum-messages-post-gate.test.ts",
  "unit/api/groups-invite-token-route.test.ts",
  "unit/rag-ingest/pii-quarantine-aggregator.test.ts",
  "unit/stripe/webhook-handler-branches.test.ts",
  "unit/billing/payment-state.test.ts",
  "unit/email/send.test.ts",
  "unit/inngest/precruise-batch-result.test.ts",
  "unit/inngest/precruise-duplicate-race.test.ts",
  "unit/inngest/extract-memory-consumer.test.ts",
  "unit/inngest/rag-cost-reconcile.test.ts",
  "unit/inngest/onboarding-stale-suspend.test.ts",
  "unit/inngest/transfer-finalize.test.ts",
  "unit/pricing/pricing-cache.test.ts",
  "unit/pricing/mock-pricing-data-source.test.ts",
  "unit/groups/invitation-token-checks.test.ts",
]);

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

function isUnguardedCandidate(src: string): boolean {
  return ABSOLUTE_TS.test(src) && WINDOW_IDENT.test(src) && !CLOCK_PINNED.test(src) && !AUDITED_MARKER.test(src);
}

describe("test time-bomb guard (#607)", () => {
  const candidates = walk(TEST_ROOT, [])
    .map((f) => ({
      rel: path.relative(TEST_ROOT, f).split(path.sep).join("/"),
      src: fs.readFileSync(f, "utf8"),
    }))
    .filter(({ src }) => isUnguardedCandidate(src))
    .map(({ rel }) => rel);

  it("flags no new test file mixing an absolute timestamp with a window/cutoff identifier", () => {
    const offenders = candidates.filter((rel) => !AUDITED_BASELINE.has(rel));
    expect(
      offenders,
      "Absolute timestamp literal in a file that references a window/cutoff/expiry constant: " +
        "make the fixture relative to Date.now(), pin the clock with vi.setSystemTime, " +
        "or add `// timebomb-audited: <reason>`. See #607 / #556.",
    ).toEqual([]);
  });

  it("keeps the audited baseline shrink-only (no stale entries)", () => {
    const stale = [...AUDITED_BASELINE].filter((rel) => !candidates.includes(rel));
    expect(stale, "Remove these from AUDITED_BASELINE; they no longer match the pattern.").toEqual([]);
  });

  it("detects the #556 shape", () => {
    expect(isUnguardedCandidate('const REPLAY_CUTOFF_MS = 1; x = "2026-08-31T22:00:00.100Z";')).toBe(true);
    expect(isUnguardedCandidate("x = new Date(Date.now() - 1).toISOString(); const REPLAY_CUTOFF_MS = 1;")).toBe(false);
    expect(isUnguardedCandidate('vi.setSystemTime(1); const REPLAY_CUTOFF_MS = 1; x = "2026-08-31T22:00:00.100Z";')).toBe(false);
  });
});
