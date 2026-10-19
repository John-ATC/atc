-- Migration: retrieval_log_aggregate_occurred_at
-- Version:   20261019201736
-- Generated: 2026-10-19T20:17:36Z by scripts/new-migration.sh
-- Branch:    feature/sweep-rag-562
-- Worktree:  agent-acae3892c162b4e41
--
-- #562 — public.aggregate_retrieval_log_pre_cutoff() has never been able to
-- execute. Its source table public.rag_retrieval_log (0003) declares
-- `occurred_at`; the function (0017) reads, filters and groups on `created_at`,
-- which only exists on the DESTINATION table rag_retrieval_log_daily. Every
-- invocation therefore aborts with 42703 (undefined_column) before inserting a
-- single daily aggregate, so the §6.12 nightly rollup is a no-op and the detail
-- rows it is supposed to summarise are the only copy of that history.
--
-- Forward repair only: 0017 stays as committed (append-only ledger).
--
-- Two further corrections, both reachable only once the function can run at all:
--   * The day bucket is pinned to UTC. `DATE(ts)` resolves a timestamptz in the
--     SESSION's TimeZone, so the same source row could bucket into different
--     days across runs. Pinning to UTC closes that one route to a split bucket
--     and nothing more. It is NOT on its own sufficient: the destination's
--     UNIQUE(tenant_id, day, outcome) with ON CONFLICT DO NOTHING discards any
--     later write to a day that already has a row, so a p_cutoff that is not
--     itself a UTC midnight splits that day across two invocations
--     deterministically. Under the 03:15 UTC cron: the run bounded at
--     2025-10-03T03:15Z writes day 2025-10-03 from that day's first 3.25
--     hours; the next night's run, bounded at 2025-10-04T03:15Z, computes the
--     remaining 20.75 hours of 2025-10-03, hits the conflict and is discarded
--     -- while the caller's DELETE retires that detail on the same bound.
--     86.5% of every day is destroyed, silently: ROW_COUNT after DO NOTHING
--     counts only the rows actually inserted, so the run still returns a
--     plausible non-zero total. UTC bucketing here and a day-aligned bound in
--     the caller (apps/rag/src/lib/retention-window.ts, consumed by
--     apps/rag/src/inngest/retrieval-log-aggregate.ts) are jointly necessary;
--     neither alone makes a UTC day whole. Because the caller's half of that
--     pair is caller discipline -- the signature accepts any TIMESTAMPTZ, so a
--     second caller added later re-opens the bug with no diagnostic -- the
--     function now REJECTS a p_cutoff that is not a UTC midnight
--     (ERRCODE 22023). Rejecting, not re-bucketing: silently flooring p_cutoff
--     here would leave the function aggregating one window while the caller's
--     DELETE retires a wider one, destroying detail that was never summarised.
--     A migration cannot be edited after merge, so the invariant is enforced
--     where it is defined rather than left to the next reader of a comment.
--   * rag_retrieval_log.outcome is nullable but rag_retrieval_log_daily.outcome
--     is NOT NULL, so one null-outcome detail row would abort the whole
--     statement (23502) and stall every tenant's rollup. Null folds into
--     'unknown' instead of taking the aggregation down.
--
-- Unchanged, deliberately: SECURITY DEFINER + `SET search_path = ''` (0017) and
-- the service-role-only EXECUTE restriction (0022, re-asserted below because a
-- grant list is cheaper to re-state than to assume; CREATE OR REPLACE preserves
-- the existing ACL, which is what makes the re-assertion a no-op rather than a
-- widening).
--
-- This nets no RLS/grants snapshot delta, but not for that reason:
-- scripts/grants-snapshot.ts restricts itself to relkind='r' and to the table
-- DML privileges SELECT/INSERT/UPDATE/DELETE (:70, :83, :85), so FUNCTION
-- EXECUTE ACLs are never captured by it at all. A brand-new function grant
-- would show exactly the same zero delta. The snapshot is silent on this axis,
-- so it is not evidence either way -- the integration suite's
-- has_function_privilege assertions are. No policy DDL here either, so the RLS
-- snapshot is likewise unchanged.

CREATE OR REPLACE FUNCTION public.aggregate_retrieval_log_pre_cutoff(
  p_cutoff TIMESTAMPTZ
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_cutoff IS NULL OR p_cutoff <> date_trunc('day', p_cutoff AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' THEN
    RAISE EXCEPTION
      'aggregate_retrieval_log_pre_cutoff: p_cutoff must be a UTC midnight, got %', p_cutoff AT TIME ZONE 'UTC'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO public.rag_retrieval_log_daily
    (tenant_id, day, outcome, request_count, avg_latency_ms, p95_latency_ms)
  SELECT
    tenant_id,
    (occurred_at AT TIME ZONE 'UTC')::DATE AS day,
    COALESCE(outcome, 'unknown') AS outcome,
    COUNT(*)::INTEGER AS request_count,
    COALESCE(AVG(retrieval_latency_ms), 0)::INTEGER AS avg_latency_ms,
    COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY retrieval_latency_ms), 0)::INTEGER AS p95_latency_ms
  FROM public.rag_retrieval_log
  WHERE occurred_at < p_cutoff
  GROUP BY tenant_id, (occurred_at AT TIME ZONE 'UTC')::DATE, COALESCE(outcome, 'unknown')
  ON CONFLICT (tenant_id, day, outcome) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.aggregate_retrieval_log_pre_cutoff(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.aggregate_retrieval_log_pre_cutoff(TIMESTAMPTZ) TO service_role;
