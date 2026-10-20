# Session state — last updated 2026-10-20 17:10 EDT

## Just completed

- **Issue sweep finished and wrapped up.** 113 issues closed with cited evidence, 24 filed
  (#604–#627), net 89 fewer open. 26 of 27 batches merged; 1 parked by operator ruling.
- **Five MRs merged:** !28 (`fab29c08`, #563 symlink-safe entry guards for 36 script CLIs),
  !29 (`7ac57cfb`, #562 retrieval-log aggregation), !30 (`5cbf2633`, #601/#596/#586/#564
  CI classification + guards), !31 (`70cdabe7`, D-400…D-404 + two runbook corrections),
  !32 (this digest + session state).
- **One live-database change:** RAG migration `20261019201736_retrieval_log_aggregate_occurred_at`
  applied to the live RAG DB **pre-merge** per D-363, via `supabase db push` (never psql,
  per D-288). Verified read-only after: ledger row present, `uses_occurred_at=true`,
  `still_uses_created_at=false`.
- **Four issues closed as *partially met* and split before their MR merged:** #562→#618,
  #563→#623, #601→#626, #564→#627.
- **The durable record is `docs/sweeps/2026-10-19-issue-sweep.md`.** Read that, not this
  file, for what the sweep did and why.

## In flight

Nothing in flight. The working ledger `issue-sweep-ledger.json` (repository root of the
**primary checkout**, gitignored) is deleted once D-399's four-point gate passes; if it is
still present, the gate had not completed and the remaining steps are below.

## Next step

Finish D-399's wrap-up, in order. Skip any step whose evidence already exists.

1. **Four-point durability gate**, all four required before deleting anything:
   - digest *contents* verified (not just that the file exists);
   - its commit **pushed or in an open MR** — satisfied: !32 is merged;
   - the archive copy non-empty —
     `~/.codex/issue-backups/gitlab.com/harvieux-enterprises-group/atc/`;
   - counts matching **forge queries re-run at that moment**. Use
     `jq -s '[.[][] | .iid]'` on `glab api --paginate` output — splitting on newlines
     silently parses almost nothing and has twice reported every issue as unreconciled.
2. **Delete `issue-sweep-ledger.json`** from the primary checkout root, and
   `.git/issue-sweep-ledger.json.migrated` if present.
3. **Remove the four agent worktrees** under `.claude/worktrees/`:
   `agent-a41b9dc9d8187e237`, `agent-a5ace5c04eed15c94`, `agent-acae3892c162b4e41`,
   `audit-docs-31`. Check each is clean and its branch merged or gone first; leave any
   holding unpushed work and say so.
4. **Re-verify the primary checkout's toolchain afterwards.** Removing a worktree can leave
   pnpm with dangling symlinks, and the failure presents as a broken toolchain rather than
   a broken link. `CI=true pnpm install` repairs it in seconds.

## Blocked on user

Nothing blocking. Four issues carry decisions only the operator can make, each recorded on
the issue itself:

- **#583** — parked. Two premises measured false (`apps/rag/db/rls-exceptions.txt` does not
  exist; `db/rls-exceptions.txt` has 27 entries covering 13 of the 20 named tables) and one
  criterion is unsatisfiable (`database_isolation` is `when: never` except manual on
  protected pushes). A three-way re-scope is proposed on the issue.
- **#426**, **#456**, **#529** — partial; each needs an operator decision recorded.

## Open questions

- **#586** stays open on purpose: acceptance is a disjunction and neither branch is met.
  Declining to post the spawn table to satisfy branch 2, because 150s is explicitly
  watchdog headroom, not a measurement-derived bound.
- **#605** should be **closed** — no action needed. The production pipeline applies
  migrations before the code deploy, so it self-resolves on the next `release/*` promotion.
- **#625** — parallel audit agents share one worktree, and a harness writing through a
  mirror mutates its own baseline. Per-worktree allocation fixes the marker collision but
  **not** the moving baseline; the harness must take its baseline from the object DB.
  No fix decided, so nothing logged to MEMORY.
- **#619** — both `/issue-sweep` copies read `sync-token: 8` while the repo copy lacks the
  never-triage provenance check, so the drift detector reports agreement. MR **!13** is the
  stranded vehicle for that port, at token 7 — older than `dev`.
- **#359**, **#441** — verified still live with `file:line` evidence; deferred by ruling.
- **Known flake on this machine:** `tests/unit/workflows/gitlab-ci-provenance.test.ts:27`
  fails `expected null to be +0` (process killed at the 60s ceiling) when `pnpm verify` runs
  above ~2.3× cores. Five occurrences this session; passes 6/6 isolated. The operator has
  approved chaining the push to an isolated re-run of that one file **when the branch
  provably cannot cause the failure**.
