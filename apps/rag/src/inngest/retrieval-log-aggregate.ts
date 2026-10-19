// §6.12 — Retrieval log retention.
//
// Per spec: retrieval log detail kept 90 days, then aggregated. After 90
// days the per-call rows are deleted, but a daily aggregate is kept for
// long-term trend analysis.
//
// This cron runs nightly and walks forward one UTC day at a time, from the
// oldest surviving detail row up to the retention boundary. Each pass
// aggregates exactly one whole UTC day and then deletes exactly the detail it
// just aggregated.
//
// Two properties the aggregate side depends on:
//   * every bound is a UTC midnight (see @/lib/retention-window) — a bound at
//     any other instant splits a day across two runs, and the later run's
//     contribution to that day is thrown away by ON CONFLICT DO NOTHING while
//     its detail is deleted on the same bound anyway. The RPC rejects a
//     non-midnight p_cutoff outright, so a future caller that forgets this
//     fails loudly instead of destroying days;
//   * the DELETE carries the identical bound as the RPC, so detail is only
//     ever dropped once its daily aggregate for that same bound exists.
//
// The aggregate row groups by (tenant_id, day, outcome) and counts +
// avg-latencies. Deliberately coarse — keeps long-term storage cheap.

import { inngest } from "./client";
import { getRagDb } from "@/lib/db/supabase";
import { utcDayStart } from "@/lib/retention-window";

// Day-aligning the bound makes the effective retention 90–91 days rather than
// a rolling 90, which still satisfies §6.12's "retained 90 days".
const RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;

// The rollup has never once succeeded (#562), so the first run that does faces
// the entire history of the table in a single INSERT … SELECT … GROUP BY plus
// a single DELETE. A statement timeout there leaves the backlog bigger than it
// started, so cap the work per run; the walk resumes from the new oldest row
// on the next nightly pass.
const MAX_DAYS_PER_RUN = 30;

// Seeds the walk, and re-seeds it whenever a pass finds its day empty. 0003
// indexes (tenant_id, occurred_at DESC), which a global ascending min cannot
// use, so this is a seq scan until the backlog drains — measurement and index
// decision in #612. That cost is why it runs only on an empty pass and not on
// every one.
async function oldestDetailMs(db: ReturnType<typeof getRagDb>): Promise<number | null> {
  const { data, error } = await db
    .from("rag_retrieval_log")
    .select("occurred_at")
    .order("occurred_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(`[retrieval-log-aggregate] oldest-row probe failed: ${error.message}`);
  }
  return data ? Date.parse(data.occurred_at as string) : null;
}

export const retrievalLogAggregate = inngest.createFunction(
  {
    id: "retrieval-log-aggregate",
    // The walk deletes detail. Two runs overlapping would aggregate the same
    // days against ON CONFLICT DO NOTHING and delete behind each other, so
    // serialise rather than reason about it — the shape both sibling RAG crons
    // already use (openai-embedding-flush.ts:20, openai-embedding-reconcile.ts:19).
    concurrency: { limit: 1 },
    triggers: [{ cron: "15 3 * * *" }], // daily 03:15 UTC, before main-app retention crons
    // The handler throws on every failure so a run cannot report green while
    // doing nothing, but a thrown error only reaches Inngest's run history.
    // #562 went unobserved for exactly that reason, and #1273 — the same
    // invisibility class — is why tenant-registry-reconcile.ts:44 carries this.
    onFailure: async ({ error, runId }) => {
      console.error(
        "[retrieval-log-aggregate] PAGE PLATFORM ADMIN: §6.12 retrieval-log rollup failed after all " +
          "retries (runId=%s): %s. rag_retrieval_log detail is no longer being retired, so the table " +
          "grows unbounded and the 90-day retention obligation has lapsed until this is fixed.",
        runId,
        error?.message ?? String(error),
      );
    },
  },
  async () => {
    if (process.env.STAGING_MODE === "true") return { skipped_for_staging: true };

    const db = getRagDb();
    const retentionBound = utcDayStart(Date.now() - RETENTION_DAYS * DAY_MS);

    // Every failure below throws rather than returning { ok: false }: Inngest
    // records a returned value as a successful run, and a retention cron
    // reporting green while doing nothing is precisely how #562 — a 42703 on
    // every invocation — survived undetected. A thrown error fails the run,
    // retries it, and surfaces it. Retry is safe: the RPC is ON CONFLICT DO
    // NOTHING and the DELETE is bounded by the same instant.
    const firstOldest = await oldestDetailMs(db);
    if (firstOldest === null) {
      return { ok: true, days: 0, aggregated: 0, deleted: 0, caught_up: true };
    }

    let bound = new Date(utcDayStart(firstOldest).getTime() + DAY_MS);
    let days = 0;
    let aggregated = 0;
    let deleted = 0;
    let drained = false;

    // serial-await-ok: each day's DELETE must commit before the next day's
    // aggregate runs — concurrently, two bounds would aggregate overlapping
    // detail and the later ON CONFLICT DO NOTHING would discard a whole day.
    while (days < MAX_DAYS_PER_RUN && bound.getTime() <= retentionBound.getTime()) {
      const boundIso = bound.toISOString();

      const { data: aggData, error: aggErr } = await db.rpc("aggregate_retrieval_log_pre_cutoff", {
        p_cutoff: boundIso,
      });
      if (aggErr) {
        throw new Error(
          `[retrieval-log-aggregate] aggregate rpc failed at ${boundIso}: ${aggErr.message}`,
        );
      }

      const { count, error: delErr } = await db
        .from("rag_retrieval_log")
        .delete({ count: "exact" })
        .lt("occurred_at", boundIso);
      if (delErr) {
        throw new Error(
          `[retrieval-log-aggregate] delete failed at ${boundIso}: ${delErr.message}`,
        );
      }

      const inserted = aggData as number;
      const removed = count ?? 0;
      aggregated += inserted;
      deleted += removed;
      days += 1;

      if (inserted === 0 && removed === 0) {
        // Nothing lived in this day. The log is only as dense as traffic was,
        // and stepping one calendar day at a time spends the whole cap
        // crossing a quiet stretch — the walk would advance 30 days of
        // calendar per night while retiring nothing. Jump to the day holding
        // the oldest surviving row instead. That bound is still a UTC midnight
        // and still strictly greater than this one (nothing survives below
        // `bound`, so the oldest row's day starts at or after it), so the
        // delete-only-what-this-pass-aggregated invariant and loop termination
        // both hold. At worst one empty pass is spent per gap.
        const nextOldest = await oldestDetailMs(db);
        if (nextOldest === null) {
          drained = true;
          break;
        }
        bound = new Date(utcDayStart(nextOldest).getTime() + DAY_MS);
        continue;
      }

      bound = new Date(bound.getTime() + DAY_MS);
    }

    const caughtUp = drained || bound.getTime() > retentionBound.getTime();
    if (!caughtUp) {
      console.warn(
        "[retrieval-log-aggregate] backlog not drained: stopped at %s after %d days (cap %d)",
        bound.toISOString(),
        days,
        MAX_DAYS_PER_RUN,
      );
    }

    return {
      ok: true,
      days,
      aggregated,
      deleted,
      next_bound: bound.toISOString(),
      caught_up: caughtUp,
    };
  },
);
