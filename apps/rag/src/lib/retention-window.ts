// §6.12 retention bounds for the retrieval-log rollup.
//
// Every bound handed to public.aggregate_retrieval_log_pre_cutoff() must be a
// UTC midnight. The function buckets by (occurred_at AT TIME ZONE 'UTC')::DATE
// into UNIQUE(tenant_id, day, outcome) ... ON CONFLICT DO NOTHING, so a bound
// at any other instant splits one UTC day across two nightly runs: the second
// half collides with the row the first run already wrote, is discarded, and
// the caller's DELETE then drops the detail behind it on the same bound. The
// loss is permanent and silent — ROW_COUNT after DO NOTHING counts only rows
// actually inserted, so the run still reports a plausible non-zero total.

export function utcDayStart(ms: number): Date {
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
