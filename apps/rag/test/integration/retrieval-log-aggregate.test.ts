// #562 — public.aggregate_retrieval_log_pre_cutoff() executed against a real
// RAG schema. The defect it covers (the function read `created_at`, a column
// public.rag_retrieval_log has never had) is invisible to the RLS/grants
// catalog snapshots: they compare metadata and never call the function. Only
// running it proves the §6.12 rollup works.
//
// Gated on SUPABASE_RAG_DB_URL like the sibling retrieval-scope isolation
// suite: skipped in `pnpm verify` / the MR test job (no RAG DB there), run by
// ci/gitlab/nightly-tests.sh's rag_suite stage against the RAG test database
// that ci/gitlab/prepare-test-db.sh has just pushed this branch's migrations
// to. Fixtures are owned rows under throwaway tenant UUIDs and far-future
// timestamps, removed in afterAll.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { utcDayStart } from "@/lib/retention-window";

const ragDbUrl = process.env.SUPABASE_RAG_DB_URL;

const tenantA = randomUUID();
const tenantB = randomUUID();
// Far-future so the fixture window cannot overlap real retention data, and
// well clear of any real cutoff the nightly cron computes from Date.now().
const cutoff = "2090-01-12T00:00:00Z";
const day1 = "2090-01-10";
const day2 = "2090-01-11";

interface DailyRow {
  tenant_id: string;
  day: string;
  outcome: string;
  request_count: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
}

let sql: ReturnType<typeof postgres>;

function aggregate(bound: string, client: ReturnType<typeof postgres> = sql): Promise<number> {
  return client<{ inserted: number }[]>`
    SELECT public.aggregate_retrieval_log_pre_cutoff(${bound}::timestamptz) AS inserted
  `.then((rows) => rows[0]!.inserted);
}

function dailyRows(): Promise<DailyRow[]> {
  return sql<DailyRow[]>`
    SELECT tenant_id, day::text AS day, outcome, request_count, avg_latency_ms, p95_latency_ms
    FROM public.rag_retrieval_log_daily
    WHERE tenant_id IN (${tenantA}, ${tenantB})
    ORDER BY tenant_id, day, outcome
  `.then((rows) => [...rows]);
}

describe.skipIf(!ragDbUrl)("retrieval log aggregation RPC", () => {
  beforeAll(async () => {
    sql = postgres(ragDbUrl!, { max: 1 });
    await sql`
      INSERT INTO public.rag_retrieval_log
        (tenant_id, outcome, retrieval_latency_ms, occurred_at)
      VALUES
        -- tenant A, day 1, two 'success' calls → count 2, avg 200, p95 290
        (${tenantA}, 'success', 100, ${`${day1}T12:00:00Z`}::timestamptz),
        (${tenantA}, 'success', 300, ${`${day1}T18:00:00Z`}::timestamptz),
        -- same tenant + day, different outcome → its own group
        (${tenantA}, 'miss',     50, ${`${day1}T06:00:00Z`}::timestamptz),
        -- nullable source outcome folds to 'unknown' instead of aborting the
        -- INSERT on the daily table's NOT NULL outcome
        (${tenantA}, NULL,        5, ${`${day1}T03:00:00Z`}::timestamptz),
        -- same tenant + outcome, next UTC day → its own group
        (${tenantA}, 'success',  10, ${`${day2}T09:00:00Z`}::timestamptz),
        -- other tenant, same day + outcome → its own group
        (${tenantB}, 'success',   7, ${`${day1}T09:00:00Z`}::timestamptz),
        -- exactly at the cutoff: excluded, the filter is strictly older-than
        (${tenantA}, 'success', 999, ${cutoff}::timestamptz),
        -- after the cutoff: excluded
        (${tenantA}, 'success', 998, '2090-01-13T10:00:00Z'::timestamptz)
    `;
  });

  afterAll(async () => {
    if (!sql) return;
    await sql`DELETE FROM public.rag_retrieval_log_daily WHERE tenant_id IN (${tenantA}, ${tenantB})`;
    await sql`DELETE FROM public.rag_retrieval_log WHERE tenant_id IN (${tenantA}, ${tenantB})`;
    await sql.end();
  });

  it("aggregates pre-cutoff rows per tenant, UTC day and outcome", async () => {
    expect(await aggregate(cutoff)).toBe(5);

    const byKey = new Map(
      (await dailyRows()).map((row) => [`${row.tenant_id}|${row.day}|${row.outcome}`, row]),
    );

    expect(byKey.get(`${tenantA}|${day1}|success`)).toMatchObject({
      request_count: 2,
      avg_latency_ms: 200,
      p95_latency_ms: 290,
    });
    expect(byKey.get(`${tenantA}|${day1}|miss`)).toMatchObject({
      request_count: 1,
      avg_latency_ms: 50,
      p95_latency_ms: 50,
    });
    expect(byKey.get(`${tenantA}|${day1}|unknown`)).toMatchObject({ request_count: 1 });
    expect(byKey.get(`${tenantA}|${day2}|success`)).toMatchObject({
      request_count: 1,
      avg_latency_ms: 10,
    });
    expect(byKey.get(`${tenantB}|${day1}|success`)).toMatchObject({
      request_count: 1,
      avg_latency_ms: 7,
    });

    // The latency-999/998 rows sit at and after the cutoff: no aggregate row
    // may exist for their day, and no earlier group may have absorbed them
    // (6 = the 6 pre-cutoff fixture rows, out of 8 inserted).
    expect([...byKey.values()].filter((row) => row.day >= "2090-01-12")).toHaveLength(0);
    expect([...byKey.values()].reduce((sum, row) => sum + row.request_count, 0)).toBe(6);
  });

  it("is a no-op on rerun and never mutates the source detail rows", async () => {
    // Own precondition rather than a dependency on case order: the RPC is
    // idempotent, so establishing it here costs one no-op call when the whole
    // file runs and makes `vitest -t` on this case alone exit 0.
    await aggregate(cutoff);
    const before = await dailyRows();
    const detailBefore = await sql<{ id: string; occurred_at: string; outcome: string | null }[]>`
      SELECT id, occurred_at::text AS occurred_at, outcome
      FROM public.rag_retrieval_log
      WHERE tenant_id IN (${tenantA}, ${tenantB})
      ORDER BY id
    `;

    expect(await aggregate(cutoff)).toBe(0);

    expect(await dailyRows()).toEqual(before);
    const detailAfter = await sql<{ id: string; occurred_at: string; outcome: string | null }[]>`
      SELECT id, occurred_at::text AS occurred_at, outcome
      FROM public.rag_retrieval_log
      WHERE tenant_id IN (${tenantA}, ${tenantB})
      ORDER BY id
    `;
    expect([...detailAfter]).toEqual([...detailBefore]);
    expect(detailAfter).toHaveLength(8);
  });

  // The regression's teeth: restore the pre-#562 body inside a transaction that
  // is always rolled back, and prove the RPC cannot run at all against it.
  it("raises undefined_column when the pre-#562 source timestamp is restored", async () => {
    await aggregate(cutoff);
    const rollback = new Error("rollback");
    const failure = await sql
      .begin(async (tx) => {
        await tx.unsafe(`
          CREATE OR REPLACE FUNCTION public.aggregate_retrieval_log_pre_cutoff(p_cutoff TIMESTAMPTZ)
          RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $defective$
          DECLARE v_count INTEGER;
          BEGIN
            INSERT INTO public.rag_retrieval_log_daily
              (tenant_id, day, outcome, request_count, avg_latency_ms, p95_latency_ms)
            SELECT tenant_id, DATE(created_at), outcome, COUNT(*)::INTEGER, 0, 0
            FROM public.rag_retrieval_log
            WHERE created_at < p_cutoff
            GROUP BY tenant_id, DATE(created_at), outcome
            ON CONFLICT (tenant_id, day, outcome) DO NOTHING;
            GET DIAGNOSTICS v_count = ROW_COUNT;
            RETURN v_count;
          END;
          $defective$;
        `);
        await tx.unsafe(
          `SELECT public.aggregate_retrieval_log_pre_cutoff('${cutoff}'::timestamptz)`,
        );
        throw rollback;
      })
      .catch((error: unknown) => error);

    expect(failure).not.toBe(rollback);
    expect(failure).toMatchObject({ code: "42703" });
    expect(String((failure as { message?: string }).message)).toContain("created_at");

    // The committed definition survived the rolled-back transaction.
    expect(await aggregate(cutoff)).toBe(0);
  });

  // "Every bound is a UTC midnight" was caller discipline plus a comment, while
  // the signature accepts any TIMESTAMPTZ — so a second caller added later
  // (a backfill script, an admin tool) re-opens #562's split-day loss with no
  // diagnostic. The function rejects rather than re-buckets: silently flooring
  // p_cutoff would leave it aggregating a narrower window than the caller's
  // DELETE retires, destroying detail that was never summarised.
  it("rejects a p_cutoff that is not a UTC midnight instead of splitting the day", async () => {
    await aggregate(cutoff);
    const before = await dailyRows();

    const failure = await aggregate(`${day2}T03:15:00Z`).catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "22023" });
    expect(String((failure as { message?: string }).message)).toContain("UTC midnight");
    // It refuses before writing: no partial day landed on the way to failing.
    expect(await dailyRows()).toEqual(before);
  });

  it("keeps EXECUTE on the maintenance RPC restricted to service_role", async () => {
    const [privileges] = await sql<{ service_role: boolean; anon: boolean; authenticated: boolean }[]>`
      SELECT
        has_function_privilege('service_role', 'public.aggregate_retrieval_log_pre_cutoff(timestamptz)', 'EXECUTE') AS service_role,
        has_function_privilege('anon',          'public.aggregate_retrieval_log_pre_cutoff(timestamptz)', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'public.aggregate_retrieval_log_pre_cutoff(timestamptz)', 'EXECUTE') AS authenticated
    `;
    expect(privileges).toEqual({ service_role: true, anon: false, authenticated: false });
  });
});

// The bound the nightly cron hands the RPC decides whether a UTC day survives.
// The cron fires at 03:15, so an unfloored bound straddles two UTC days: the
// day it opens on already carries a row from the previous night's run, the
// second contribution collides with UNIQUE(tenant_id, day, outcome) and is
// thrown away by ON CONFLICT DO NOTHING, and the caller deletes that detail on
// the same bound. Nothing surfaces it — ROW_COUNT after DO NOTHING counts only
// rows actually inserted. This drives the production bound derivation
// (apps/rag/src/lib/retention-window.ts) with two consecutive 03:15 firings and
// asserts the day in between is recorded whole.
describe.skipIf(!ragDbUrl)("consecutive nightly bounds keep a UTC day whole", () => {
  const tenantC = randomUUID();
  const splitDay = "2090-02-11";
  let sqlC: ReturnType<typeof postgres>;

  const boundFor = (firingInstant: string): string =>
    utcDayStart(Date.parse(firingInstant)).toISOString();

  beforeAll(async () => {
    sqlC = postgres(ragDbUrl!, { max: 1 });
    await sqlC`
      INSERT INTO public.rag_retrieval_log
        (tenant_id, outcome, retrieval_latency_ms, occurred_at)
      VALUES
        -- the day before: gives the first run a row to write, so the second
        -- run's attempt at the split day is a second write, not a first one
        (${tenantC}, 'success', 50, '2090-02-10T12:00:00Z'::timestamptz),
        -- before 03:15 on the split day
        (${tenantC}, 'success', 100, ${`${splitDay}T01:00:00Z`}::timestamptz),
        -- after 03:15 on the split day: an unfloored bound strands this one
        (${tenantC}, 'success', 300, ${`${splitDay}T09:00:00Z`}::timestamptz)
    `;
  });

  afterAll(async () => {
    if (!sqlC) return;
    await sqlC`DELETE FROM public.rag_retrieval_log_daily WHERE tenant_id = ${tenantC}`;
    await sqlC`DELETE FROM public.rag_retrieval_log WHERE tenant_id = ${tenantC}`;
    await sqlC.end();
  });

  it("floors a 03:15 firing instant to the UTC midnight that opens it", () => {
    expect(boundFor(`${splitDay}T03:15:00Z`)).toBe(`${splitDay}T00:00:00.000Z`);
  });

  it("records the whole split day, not the slice before the cron fired", async () => {
    // Two consecutive nightly runs, bounds derived the way the handler derives
    // them. Unfloored, run 1 writes 01:00–03:15 of the split day and run 2's
    // full-day recount is discarded; floored, run 1 stops at the day boundary
    // and run 2 contributes the day once, entire.
    await aggregate(boundFor(`${splitDay}T03:15:00Z`), sqlC);
    await aggregate(boundFor("2090-02-12T03:15:00Z"), sqlC);

    const [row] = await sqlC<{ request_count: number; avg_latency_ms: number }[]>`
      SELECT request_count, avg_latency_ms
      FROM public.rag_retrieval_log_daily
      WHERE tenant_id = ${tenantC} AND day = ${splitDay}::date AND outcome = 'success'
    `;

    expect(row).toMatchObject({ request_count: 2, avg_latency_ms: 200 });
  });
});
