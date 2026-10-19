// #562 — the §6.12 nightly rollup addressed public.rag_retrieval_log by a
// `created_at` column that table never had, in the aggregation RPC and again
// in the retention delete here. PostgREST resolves column names at request
// time, so the delete failed with 42703 on every run and detail rows were
// never retired. These pin the column the retention window is measured on,
// that every bound is a UTC midnight (a mid-day bound splits a day across two
// runs and ON CONFLICT DO NOTHING throws one half away), that detail is only
// deleted once the aggregate for that same bound landed, that a run is capped
// so a never-drained backlog cannot time out in one statement, that a quiet
// stretch in the log cannot consume that cap, and that failures throw and
// page rather than reporting a green no-op run.
//
// The clock is pinned to the cron's own firing instant so the expected bounds
// are literals rather than a second implementation of the flooring rule.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: (config: unknown, handler: unknown) => ({ config, handler }),
  },
}));

const DAY_MS = 86_400_000;
// 03:15 UTC — the cron's trigger, and the worst case for the split-bucket bug.
const NOW = "2026-10-19T03:15:00.000Z";
// utcDayStart(NOW - 90 days). Every bound a run may use is <= this.
const RETENTION_BOUND = "2026-07-21T00:00:00.000Z";

interface Call {
  rpc?: { fn: string; args: Record<string, unknown> };
  del?: { table: string; column: string; value: unknown };
  probe?: true;
}

let calls: Call[];
let rpcError: { message: string } | null;
let delError: { message: string } | null;
let oldestError: { message: string } | null;
// Each queue is consumed one entry per call; the last entry sticks, so a
// single-entry queue is a constant. Multi-entry queues script a run where the
// day the walk lands on is empty.
let oldestRows: ({ occurred_at: string } | null)[];
let rpcInserts: number[];
let delCounts: number[];

function take<T>(queue: T[]): T {
  return queue.length > 1 ? queue.shift()! : queue[0]!;
}

const currentDb = {
  rpc(fn: string, args: Record<string, unknown>) {
    calls.push({ rpc: { fn, args } });
    return Promise.resolve({ data: take(rpcInserts), error: rpcError });
  },
  from(table: string) {
    const chain = {
      select(_columns: string) {
        return chain;
      },
      order(_column: string, _opts: { ascending: boolean }) {
        return chain;
      },
      limit(_n: number) {
        return chain;
      },
      maybeSingle() {
        calls.push({ probe: true });
        return Promise.resolve({ data: take(oldestRows), error: oldestError });
      },
      delete(_opts: { count: string }) {
        return chain;
      },
      lt(column: string, value: unknown) {
        calls.push({ del: { table, column, value } });
        return Promise.resolve({ count: take(delCounts), error: delError });
      },
    };
    return chain;
  },
};

vi.mock("@/lib/db/supabase", () => ({
  getRagDb: () => currentDb,
}));

interface LoadedFunction {
  config: Record<string, unknown>;
  handler: () => Promise<Record<string, unknown>>;
}

async function loadAggregate(): Promise<LoadedFunction> {
  vi.resetModules();
  const { retrievalLogAggregate } = await import("@/inngest/retrieval-log-aggregate");
  return retrievalLogAggregate as unknown as LoadedFunction;
}

async function runAggregate(): Promise<Record<string, unknown>> {
  return (await loadAggregate()).handler();
}

function cutoffs(): string[] {
  return calls.flatMap((c) => (c.rpc ? [c.rpc.args.p_cutoff as string] : []));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  calls = [];
  rpcError = null;
  delError = null;
  oldestError = null;
  // 17:42 on the day before the retention bound: the handler must floor this
  // itself, so exactly one whole UTC day is in scope.
  oldestRows = [{ occurred_at: "2026-07-20T17:42:00.000Z" }];
  rpcInserts = [7];
  delCounts = [3];
  process.env.STAGING_MODE = "false";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("retrieval-log-aggregate retention", () => {
  it("retires detail rows by occurred_at, the column the table actually has", async () => {
    const result = await runAggregate();

    const del = calls.find((c) => c.del)?.del;
    expect(del?.table).toBe("rag_retrieval_log");
    expect(del?.column).toBe("occurred_at");
    expect(result).toMatchObject({ ok: true, days: 1, aggregated: 7, deleted: 3, caught_up: true });
  });

  it("deletes exactly the window it just aggregated", async () => {
    await runAggregate();

    const rpc = calls.find((c) => c.rpc)?.rpc;
    expect(rpc?.fn).toBe("aggregate_retrieval_log_pre_cutoff");
    // Same instant on both sides: detail may only be dropped once its daily
    // aggregate for that bound exists.
    expect(calls.find((c) => c.del)?.del?.value).toBe(rpc?.args.p_cutoff);
  });

  // The #562 blocker: the RPC buckets by UTC date under ON CONFLICT DO
  // NOTHING, so a bound at 03:15 (the cron's own firing time) straddles two
  // UTC days — the day it opens on already has a row from last night's run,
  // collides, is discarded, and its detail is deleted on the same bound
  // regardless. Flooring the bound is what prevents that.
  it("bounds every pass on a UTC midnight, never the cron's firing instant", async () => {
    await runAggregate();

    // Not 2026-07-21T03:15:00.000Z, which is what an unfloored cutoff gives.
    expect(cutoffs()).toEqual([RETENTION_BOUND]);
    // Flooring makes the effective retention 90–91 days, still within §6.12's
    // "retained 90 days".
    const ageDays = (Date.now() - Date.parse(RETENTION_BOUND)) / DAY_MS;
    expect(ageDays).toBeGreaterThanOrEqual(90);
    expect(ageDays).toBeLessThan(91);
  });

  it("walks one whole UTC day per pass, aggregate and delete on the same bound", async () => {
    oldestRows = [{ occurred_at: "2026-07-18T17:42:00.000Z" }];

    const result = await runAggregate();

    const bounds = cutoffs();
    expect(bounds).toEqual([
      "2026-07-19T00:00:00.000Z",
      "2026-07-20T00:00:00.000Z",
      RETENTION_BOUND,
    ]);
    expect(calls.flatMap((c) => (c.del ? [c.del.value] : []))).toEqual(bounds);
    expect(result).toMatchObject({ days: 3, aggregated: 21, deleted: 9, caught_up: true });
  });

  // The table has never been retired, so the first run that works faces the
  // whole history. Without a cap that is one unbounded GROUP BY plus one
  // unbounded DELETE — and a statement timeout leaves the backlog larger than
  // it started.
  it("caps a catch-up run and reports that the backlog is not drained", async () => {
    oldestRows = [{ occurred_at: "2026-01-01T17:42:00.000Z" }];

    const result = await runAggregate();

    expect(cutoffs()).toHaveLength(30);
    expect(cutoffs()[0]).toBe("2026-01-02T00:00:00.000Z");
    expect(result).toMatchObject({
      days: 30,
      caught_up: false,
      next_bound: "2026-02-01T00:00:00.000Z",
    });
  });

  // The log is only as dense as traffic was. Stepping one calendar day at a
  // time spends the whole 30-day cap crossing a quiet stretch — a backlog with
  // a two-month gap in it would advance 30 days of calendar per night and
  // retire nothing, so the §6.12 obligation stays lapsed while the run keeps
  // reporting work. Re-seeding from the oldest surviving row skips the gap.
  it("jumps the bound across an empty stretch instead of spending the cap on it", async () => {
    oldestRows = [
      { occurred_at: "2026-05-01T06:00:00.000Z" },
      // what the re-probe finds once 2026-05-01 has been retired
      { occurred_at: "2026-07-19T06:00:00.000Z" },
    ];
    rpcInserts = [7, 0, 7];
    delCounts = [3, 0, 3];

    const result = await runAggregate();

    expect(cutoffs()).toEqual([
      "2026-05-02T00:00:00.000Z", // the day holding the first oldest row
      "2026-05-03T00:00:00.000Z", // empty: nothing aggregated, nothing deleted
      "2026-07-20T00:00:00.000Z", // jumped to the day after the new oldest row
      RETENTION_BOUND,
    ]);
    // Still a midnight on every pass, and the DELETE still carries the bound
    // its own aggregate used.
    expect(calls.flatMap((c) => (c.del ? [c.del.value] : []))).toEqual(cutoffs());
    expect(result).toMatchObject({ days: 4, caught_up: true });
  });

  it("stops early when the re-probe finds no detail left", async () => {
    oldestRows = [{ occurred_at: "2026-05-01T06:00:00.000Z" }, null];
    rpcInserts = [7, 0];
    delCounts = [3, 0];

    const result = await runAggregate();

    expect(cutoffs()).toEqual(["2026-05-02T00:00:00.000Z", "2026-05-03T00:00:00.000Z"]);
    expect(result).toMatchObject({ days: 2, aggregated: 7, deleted: 3, caught_up: true });
  });

  it("does nothing when no detail rows remain", async () => {
    oldestRows = [null];

    expect(await runAggregate()).toMatchObject({ ok: true, days: 0, caught_up: true });
    expect(calls.filter((c) => c.rpc || c.del)).toHaveLength(0);
  });

  // Returning { ok: false } is recorded by Inngest as a successful run. That is
  // how #562 — a 42703 on every single invocation — stayed invisible, and for a
  // retention cron the cost of staying invisible is an unbounded source table
  // and a lapsed §6.12 obligation.
  it("throws instead of reporting a green run when the aggregation RPC fails", async () => {
    rpcError = { message: "boom" };

    await expect(runAggregate()).rejects.toThrow("boom");
    expect(calls.filter((c) => c.del)).toHaveLength(0);
  });

  it("throws instead of reporting a green run when the retention delete fails", async () => {
    delError = { message: "delete boom" };

    await expect(runAggregate()).rejects.toThrow("delete boom");
  });

  it("throws instead of reporting a green run when the oldest-row probe fails", async () => {
    oldestError = { message: "probe boom" };

    await expect(runAggregate()).rejects.toThrow("probe boom");
    expect(calls.filter((c) => c.rpc || c.del)).toHaveLength(0);
  });

  // Throwing fails the run, but a failed run is only visible to someone
  // opening Inngest's run history. #1273 — a sibling RAG cron that "never ran
  // in prod for weeks" — is the same invisibility class as #562, and is why
  // tenant-registry-reconcile.ts carries an onFailure alert.
  it("pages on retry exhaustion rather than leaving the failure in run history", async () => {
    const { config } = await loadAggregate();

    const onFailure = config.onFailure as (arg: {
      error: Error;
      runId: string;
    }) => Promise<void>;
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    await onFailure({ error: new Error("rpc exploded"), runId: "run_42" });

    const logged = errorLog.mock.calls[0]!.join(" ");
    expect(logged).toContain("PAGE PLATFORM ADMIN");
    expect(logged).toContain("rpc exploded");
    expect(logged).toContain("run_42");
    errorLog.mockRestore();
  });

  // The walk deletes detail: two overlapping runs would aggregate the same
  // days against ON CONFLICT DO NOTHING and delete behind each other.
  it("serialises runs the way both sibling RAG crons do", async () => {
    const { config } = await loadAggregate();

    expect(config.concurrency).toEqual({ limit: 1 });
  });
});
