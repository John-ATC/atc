# Issue sweep — 2026-10-19/20

Durable digest, written at wrap-up per [[D-399]]. The working ledger
(`issue-sweep-ledger.json`, gitignored, in the supervisor's primary checkout) is
deleted once this file is verified durable, so everything an operator or a future
agent needs is here rather than there.

## Operator approvals, verbatim

> "Run the full reconciliation, ci changes approved, db migrations approved"

> "You have permission to apply swl migrations and make the instruction file changes"

Read as: all 105 stale-issue reconciliations, plus supervised-path access for CI
(`.gitlab-ci.yml`, `ci/gitlab/**`) and database migrations, plus the three proposed
instruction-file edits. Two later rulings, also verbatim:

> "Leave #359 and #441 for a later sweep; just record them in the wrap-up digest."

> "That's an acceptable gate when the branch provably can't cause the failure — carry on."

## Net ledger

**113 issues closed, 24 filed — net 89 fewer open issues.**

Stated on one consistent basis: *closed* counts every issue this sweep moved to
closed, including those closed as partially-met with a remainder split out;
*filed* counts every issue this sweep created, including those four remainders.

**To recompute it, you need three exclusions, because a naive date query does not
reproduce 113.** Issues closed on this project since 2026-10-19T00:00Z number **114**:

- **Subtract #599** — closed 2026-10-19T01:23Z by MR !22, before this sweep began and
  not part of it. 114 − 1 = **113**.
- **#603 is counted as closed but not as filed.** The sweep closed it
  (2026-10-19T21:32Z) but did not create it; it predates the #604–#627 range.
- The **175 open / 13 dropped / 162 sweepable** baseline was taken at triage on
  2026-10-19 and already included #602 and #603.
- **All of this is as of wrap-up, 2026-10-20.** The 114 figure has no upper bound in the
  query, so closing anything later — #605 should be closed, and #583 is only parked —
  raises it. Bound the window at both ends to reproduce the number.

Reconciled against GitLab at wrap-up: all 113 confirmed closed, all 24 confirmed open,
zero discrepancies. The live open count of **86** satisfies 175 − 113 + 24.

| | |
|---|---|
| Issues triaged | 162 sweepable (175 open, 13 dropped on never-triage labels) |
| Closed with cited evidence | **113** |
| Filed | **24** (#604–#627) |
| Closed as *partially met* and split | **4** (#562, #563, #601, #564) |
| Batches | 27 — 26 merged, 1 parked (a batch is a unit of work, not an MR; most were read-only verify-and-close and opened none) |
| Merge requests | 4 — !28, !29, !30, !31, all merged |

## The pivot

The plan the operator approved was rebuilt before execution. Phase 1.5 investigated
the 8 highest-priority unsized issues and found **7 of 8 already fixed on `dev`**.
#575's list of stale-open issues covered **111 of the 162**, including **28 of the 30**
slated for execution. So reconciliation replaced execution: read-only verify-and-close
over the stale set, plus the handful of genuinely live issues.

The hit rate held outside the stale set too — of three issues examined in depth on the
*non-stale* side (#558, #563, #395), **two were also already fixed**.

**The durable lesson is to investigate before executing.** It held again at the very
end: the last batch (#583) was parked because two of its premises turned out false
(below).

## What shipped

| MR | Squash | Issues | What |
|---|---|---|---|
| **!28** | `fab29c08` | #563 | Symlink-safe entry guards for **36** script CLIs, through one pinned helper |
| **!29** | `7ac57cfb` | #562 | Retrieval-log aggregation repaired; migration applied to the live RAG DB pre-merge |
| **!30** | `5cbf2633` | #601, #596, #586, #564 | Agent-tree `unit_tests` rule, runtime-Markdown guard, spawn ceiling, counter diagnostics |
| **!31** | `70cdabe7` | — | D-400 … D-404, plus two runbook corrections |

### !29 — a data-loss bug caught by audit, not by tests

The original fix used a rolling 03:15 cutoff against a date-keyed
`ON CONFLICT DO NOTHING` bucket. That would have **permanently recorded 13.5% of each
UTC day and destroyed the other 86.5%** — and the MR converted a dormant `42703` into a
live deletion path, so the loss would have started on merge. Found by `d091-reviewer`,
reproduced independently, fixed by flooring every bound to a UTC midnight and enforcing
that invariant *in the function* (`22023`) rather than trusting callers. See D-401.

A second audit round then made the first round's own warning obsolete: the midnight
guard eliminated the apply→deploy hazard that an earlier revision had prescribed a
`DELETE FROM` remedy for. The withdrawal is recorded on the MR so anyone who read the
old revision does not run it.

### !30 — a guard that proved the wrong thing, twice

Round 1's mutation proof was **false**: the `<md-directory-scan>` binding worked for
**1 of 3** rows, because a JSDoc comment naming the tree satisfied the resolver on its
own. Round 3 then found the comment-stripper closed only half its class — `)` and `]`
were absent from the regex-position enumeration, so a regex there read as division and an
unbounded string scan swallowed every following comment, re-opening the round-1 hole from
one ordinary line. The fix bounds the **string scan at a newline** rather than extending
the enumeration, capping the blast radius however incomplete position detection is;
verified byte-identical across **2018** tracked source files — that count is
`git ls-files` filtered to `ts|tsx|js|jsx|mjs|cjs|sh|rb|py`, measured at MR !30's head
`3227867b`; the same filter on later `dev` gives a larger number as files land.

## Issues filed (#604–#627)

Titled, because once the ledger is gone a bare number tells a reader nothing.

**Correctness**
- **#604** — Dedup commissions before the double-payout UNIQUE indexes: operator ruling + prod snapshot run (remainder of #321)
- **#607** — Audit test fixtures for absolute timestamps that age past window/cutoff constants (time-bomb tests)
- **#611** — Drop the unused indexes identified in #395 — contract step
- **#612** — `rag_retrieval_log` has no index supporting the retention walk's oldest-row probe
- **#614** — Production DB is ~5 weeks ahead of the production build: audit D-383's grant revoke against the 0.9.4 code
- **#616** — Zero-decimal currencies still render 100× too small on four `fromCents` display paths (remainder of #330)
- **#617** — Harden `aggregate_retrieval_log_pre_cutoff`: reject non-finite `p_cutoff`, cover the UTC render
- **#621** — `md-directory-scan` binds to the directory *named* in a file, not the one the scan uses (residual leak (a) from !30)

**Guards that do not guard**
- **#610** — `check:column-readers` never inspects filter arguments, so a nonexistent column in `.lt()`/`.eq()` ships silently
- **#613** — The reviewed-contract machinery is itself unpinned, and `verify.rb` cannot see a deleted pin
- **#615** — `post-audit-comment.sh --check` ignores the D-395 doc-only exemption, so it reports missing markers on every doc-only MR
- **#620** — `MEMORY.md` append-only is enforced only against `Edit`/`Write`; a `Bash` write bypasses the hook and CI does not check it
- **#622** — Self-test assertion for the line-comment case cannot fail

**Nothing runs it**
- **#606** — No nightly failure files an issue after the GitLab migration; **no pipeline schedule exists at all**, so all five schedule kinds are dormant
- **#608** — GitLab-side coverage for the `database_isolation` single-holder invariant (remainder of #544)
- **#618** — RAG retrieval-log regression runs in no CI job: wire it into `database_isolation` or the nightly *(also the #562 remainder)*

**Process and tooling**
- **#605** — One committed migration (`20260907030924_resend_event_ordering`) is unapplied in prod and no guard covers it
- **#609** — Convert the four `ci/gitlab` entry guards to the shared realpath main-module check (out of scope of MR !28)
- **#619** — `issue-sweep` copy-sync: both copies read `sync-token: 8` while a shared lesson is missing from the repo copy
- **#624** — `pr-workflow.md:44` describes agent-tree coverage in two tenses; settle it once MR !30 merges
- **#625** — Parallel audit agents share one worktree; in-place mutation experiments can void the other's marker

**Remainders from partially-met closures** *(#618 above is the fourth)*
- **#623** — Remainder of #563: caller/classification census, the vacuous `/var` test, and CLI-level coverage for the other 32 guards
- **#626** — Remainder of #601: observe the `unit_tests`-only pipeline on the first agent-tree-only MR
- **#627** — Remainder of #564: explicit unknown diagnostic, E2E CLI print coverage, failure-path test

That is 24 distinct issues; #618 appears under two headings because it is both.

## Instruction updates applied

Three, all landed in !31 and audited:

1. **`docs/runbooks/migrations.md`** — item 1 now names what `relkind='r'` excludes
   (functions, views, materialized views, sequences, foreign tables), cites
   `public.attribution_rollup` as the trap — a materialized view with real grants, absent
   from the snapshot, that reads like a table — and records that grants on these are
   covered by **no** repo-wide guard.
2. **`docs/runbooks/pr-workflow.md`** — the agent-tree `unit_tests` rule, written in both
   tenses while !30 was open. **#624** tracks settling it to one tense now that !30 has merged.
3. **`MEMORY.md`** — D-400 through D-404.

## Decisions logged

- **D-400** — the sweep itself: the stale-backlog finding, the dormant schedules, and the
  grants-snapshot scope
- **D-401** — RAG retrieval-log retention is 90–91 days, and the UTC-midnight bound is
  enforced in the function rather than trusted to callers
- **D-402** — the retention cron throws instead of returning `{ok:false}`, because Inngest
  records a *returned* value as a successful run — the exact mechanism by which #562 ran
  green on a `42703` every night since `0017`
- **D-403** — supersedes three D-397 statements, one of which had become **harmful advice**
- **D-404** — symlink-safe script entry guards, and the evidence lesson below

## Still open, deliberately

- **#583** — parked by operator ruling. Pre-execution investigation found two premises
  false: `apps/rag/db/rls-exceptions.txt` **does not exist** (the real file is
  `db/rls-exceptions.txt`, with 27 spec-referenced entries, **13 of the 20** named tables
  already listed), and criterion 3's CI gate **cannot be demonstrated** — `database_isolation`
  is `when: never` except manual on protected pushes. The 441-policies / zero-tests headline
  does hold. Findings on the issue; suggested three-way split there.
- **#586** — acceptance is a disjunction and neither branch is met. Declining to post the
  spawn table to satisfy branch 2, because 150s is explicitly *watchdog headroom*, not a
  measurement-derived bound; transcribing numbers would make the criterion look satisfied
  without being so.
- **#605** — **should be closed; no action needed.** `ci/gitlab/deploy-production.sh:29-33`
  runs `db push --include-all` and `:34` the drift check, both *before* the Vercel deploy,
  so the migration self-applies on the **next `release/*` promotion** — not on any merge to
  `dev`. An earlier note on that issue claiming a "deploy-ordering landmine" was wrong and
  has been withdrawn. The issue's other half — that no guard covers the gap meanwhile —
  belongs to **#606** (no schedules, so `prod_drift` never runs) and **#614**.
- **#359**, **#441** — both verified still live, with `file:line` evidence on the issues;
  left for a later sweep by operator ruling. #359: four `Promise.all` reads destructured
  as `{ data }`, discarding `error`, then a bare early return. #441: `daysUntil` diffs a
  UTC-midnight date-only string against local `new Date()` three lines from a correctly
  UTC-pinned sibling.
- **#426**, **#456**, **#529** — partial; each needs an operator decision recorded on it.

## Lessons

**Investigate before executing.** 7 of 8, then 2 of 3, then #583's false premises. An
issue's description is a claim about the tree at filing time, not a fact about it now.

**A claim about the baseline must be read from the baseline.** The recurring false
statement across nine audit rounds on !28 was a fact about what `origin/dev` contains,
grepped from the *working tree* — where the MR had already changed the thing being
described. One such claim was confirmed by a second auditor and by a supervisor brief
before a third refused it and cited `git show`.

**Line anchors in an entry sequenced around a merge are unstable by construction.** A
dated entry absorbs a stale *figure*, because it says when it was measured. It cannot
absorb a stale *line number*, because the file moves underneath it. D-403 drops two
anchors for this reason and keeps one that is identical on both refs — which is the test:
cite a line only if both refs agree.

**A check that cannot fail is worse than no check.** Found four times: the `md-directory-scan`
binding (1 of 3 rows), a self-test whose assertion passes whether stripping works or is
deleted (#622), a `/var` platform test that passes vacuously where the alias is absent
(#623), and a mutation harness whose six "failures" were `ERR_MODULE_NOT_FOUND`. Two of
those were caught by the agent that wrote them, by asking why the failure *reasons* were empty.

**Two writers must never share a worktree — including read-only ones.** Two fix agents
collided once; later, two *auditors* collided, because falsifying a finding means mutating
the thing. #625.

**Partially met is a verdict, not a failure.** Four issues closed that way, each with its
remainder filed **before** the merge. The one time that sequencing slipped (#562, framed
after), the substance was tracked throughout — but the ordering is what makes the split
reviewable.

## Supervisor errors, recorded

**Fifteen: thirteen of judgement or relay, two of dispatch.** Listed in full, because an
audit of this digest pointed out that an earlier draft claimed thirteen and described
four — and the other nine would have vanished with the ledger. Every one was caught by an
agent or an audit, not by me.

**Compressing a precise claim and losing its qualifier** (four, all the same shape)

1. Relayed `d091`'s "7 false positives" into a fix brief. The figure is **48 of 82**, 13 of
   them not guarded scripts. The fix agent measured it and refused mine.
2. Listed `const script = process.argv[1] || "unknown"` as must-NOT-match in a brief. It
   carries `||`, so it trips under **both** predicates; the file's own comment documented
   it as deliberate.
3. Wrote the MR !28 description stale **twice** — documented a limitation the round had
   just fixed, and said 35 CLIs when it was 36.
4. Wrote "~2.7× the worst measured spawn" into a #586 note and a fix brief. 150/70.8 =
   **2.12×**; 2.7× holds only against the worst *post-fix* spawn. It landed in a test
   comment written to survive squash-merge, in the round that withdrew another claim for
   overstatement.

**Passing an unverified citation into a brief, where it propagated**

5. Relayed a fix agent's correction into an auditor's brief; the auditor then **confirmed
   the error**. `fab29c08^:scripts/enumerate-api-routes.ts:91` does spell
   `import.meta.filename` — the agent had grepped the working tree, where the MR had
   already converted it. A third reviewer refused it and cited `git show`.
   *(Cited against `fab29c08^` — !28's own parent — rather than `origin/dev`, because !28
   converted that guard: today's `dev` has `isMainModule(import.meta.url)` at `:92`. An
   audit of this digest caught me making the unstable-coordinate mistake inside the
   paragraph describing it.)*
6. Cited `:202-203` for a claim that lives at `:204-212`.
7. Told a fix agent to run `node ci/gitlab/verify-falsifiers.rb` — it is Ruby.

**Asserting a fact about the repo from memory instead of reading it**

8. **Regressed a correct line anchor** (`funes-memory.ts:19` → `:18`) and justified it with
   a "convention of citing dev" that does not exist in that file.
9. **Had #601 backwards** — described a *subtraction* as an *addition*, in two documents
   and to the operator. `dev`'s shared rule already carries the agent trees; #601 moves
   them out, so seven jobs stop and none starts.
10. Told the operator #605 needed their hands, having never read
    `ci/gitlab/deploy-production.sh`, which applies migrations before the code deploy.
11. Cited a line anchor that **two valid refs disagree about** — `:25` on `dev`, `:31` at
    !30's head. Fixed by dropping the anchor, not renumbering it.

**Process**

12. Did not use the `acceptance-verifier` for #562's closure, and framed its split *after*
    the merge rather than before. Every later closure went through it, before merging.
13. Ran **every audit at Opus**, against D-317's explicit rule that re-runs are Sonnet and
    that !30/!31 never met an escalation trigger. This exhausted a session limit and
    blocked the sweep. The Sonnet runs that followed returned complete verdicts, found
    real errors, and cost roughly half.

**Dispatch**

14. Sent **two fix agents into one worktree** (!30). The first found the foreign edits,
    refused to destroy them, and committed only its own.
15. Sent **both audit agents into one worktree**, where one mutates in place to falsify.
    Three files became self-referential symlinks for ~3 minutes and the other agent's
    marker was refused. Filed as **#625**, which also records the sharper point: a harness
    writing through a mirror mutates its own baseline.

**Two of my own verification tools returned confident wrong answers**, both caught only
because the result was implausible: `comm` on numerically-sorted input (reported 110 of
110 closures unreconciled), and a parser splitting `glab --paginate` output on newlines
(reported 113 of 113). Neither errored. For paginated `glab` output use
`jq -s '[.[][] | .iid]'`.

## Provenance

Ledger: `issue-sweep-ledger.json`, at the primary checkout root, gitignored — **deleted
only after** this digest passed D-399's four-point gate, which includes a non-empty
archive copy at `~/.codex/issue-backups/gitlab.com/harvieux-enterprises-group/atc/`. Raw captures under `~/.cache/claude-raw-logs/atc/2026-10-19-*` and
`2026-10-20-*`. Audit markers are on each MR as hash-bound notes.
