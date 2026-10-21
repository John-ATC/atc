# Session state — last updated 2026-10-21 01:14 EDT

## Just completed

- **MR !33 merged** (squash `c233664f`, merge `ce5003dc`). The repo copy of `/issue-sweep`
  is now at `sync-token: 9`. It has the never-triage provenance check ported from the
  portable copy and hardened: paginated `jq -s` calls on `:id`, a drop-set slice filtered
  to `deferred`, the bulk-write rule hedged as a heuristic, and measured vs inferred
  claims marked. It also adds three lessons from the 2026-10-20 sweep:
  - auditors get a clone each;
  - a check that cannot fail is worse than no check;
  - never cite a line anchor two valid refs disagree about.

  `.gitignore` now covers `supabase/.temp/` and `apps/*/supabase/.temp/`.
- **The MR took four audit rounds.** Every round found a real dangling pointer, and three
  of the four were introduced by the pass fixing the previous one. Round 4 was clean on
  both auditors.
- **Portable copy synced** to `sync-token: 9` in `~/.claude` (`d3268ad`). The committed
  copy had been at **token 3**, so tokens 4–8 were committed first, separately and
  exactly as found (`69f413d`). Also committed there: `RTK.md` (`bf955ef`), and a
  `.gitignore` exclusion for `skills/synced/` (`919c04f`), which holds the claude.ai
  skill cache, 13 MB, app-managed and licensed. `~/.claude` is clean and **not pushed**;
  its `origin` is the suspended GitHub account.
- **#626 closed.** All four criteria are observed. Criterion 3 comes from
  `audit_marker_gate` on pipeline `2969945589` (at `b656c6a4`, an agent-tree-only diff),
  which demanded both `d091-audit:v1` and `prepr-audit:v1`. Raw log:
  `~/.cache/claude-raw-logs/atc/2026-10-21-p2969945589-audit_marker_gate.log`.
- **Filed:**
  - #628: `CLAUDE.md:319` still documents a bare `<marker>`, which the posting script
    rejects.
  - #629: the classification test probes one synthetic path per agent tree, so a
    narrowed `.claude/agents/*` re-add would pass it.
- **#619 progress noted:** criteria 2 and 3 are met; 1 and 4 remain.
- **Issue archive refreshed:**
  - `atc-issues-state-20261021T051229Z.ndjson` (629 rows);
  - notes for #619, #626, #628, #629 in `atc-sweep-followups-20261021T051317Z-*.ndjson`.
- **D-399 wrap-up is complete:** the ledger is deleted, the agent worktrees are removed,
  and no node_modules links are broken.

## In flight

Nothing in flight — clean checkpoint once this SESSION.md MR merges.

## Next step

No sweep work pending. Candidates, highest value first:

1. **#629.** Small CI-test fix with a falsification criterion. Pinned file, so it needs
   the contract refresh.
2. **#628.** One-line `CLAUDE.md` edit. Needs operator approval.
3. **#625.** Teach both audit agents to baseline from the object DB rather than the
   worktree. The clone-each rule removes the shared-tree hazard, but neither agent's own
   instructions require an object-DB baseline yet.

## Blocked on user

- **#628.** Root `CLAUDE.md` edits need explicit approval.
- **#619 criteria 1 and 4.** Rule on the canonical arrangement of the two skill copies,
  and decide whether the sync-token stays an honour-system marker or becomes a hash of
  the shared sections.
- **#583** stays parked; a three-way re-scope is proposed on the issue.
- **#426, #456, #529** are partial, and each needs an operator decision recorded.

## Open questions

- **#605** needs no action. The production pipeline applies migrations before the code
  deploy, so it should resolve on the next `release/*` promotion. Close it only once the
  migration is observed applied in prod, not before.
- **#586** stays open on purpose. Neither branch of its disjunctive criterion is met, and
  150s is watchdog headroom, not a measured bound.
- **#359, #441** are verified still live and deferred by ruling.
- **Audit-dispatch traps, both measured 2026-10-20.** Both are now documented in
  `.claude/commands/issue-sweep.md`.
  - Post markers with `scripts/post-audit-comment.sh --gitlab <url> <marker>:v1 <report>`.
    Calling `ci/gitlab/post-audit-comment.sh` directly fails on `--gitlab` and on a bare
    marker.
  - Clone each auditor with `git clone --branch`. A worktree each is refused, and a
    `--detach` worktree fails the branch-name guard.
- **Known flake on this machine.** `tests/unit/workflows/gitlab-ci-provenance.test.ts:27`
  gets killed at its 60s ceiling when `pnpm verify` runs above ~2.3× cores. The operator
  has approved chaining the push to an isolated re-run of that file when the branch
  provably cannot cause the failure.
- **Runner queue.** MR pipelines can sit `pending` for 30+ minutes behind the single
  shared group runner. Poll in the background with a long window rather than treating it
  as a hang.
