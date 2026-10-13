# Session state — last updated 2026-10-13 17:09 EDT

## Just completed
- Added D-390: ATC source-consuming GitLab jobs must bind checkout bytes to the expected commit, rejecting tracked blob/mode drift and nonignored untracked inputs before use and before mutation/receipt boundaries.
- The local fix branch passes full `pnpm verify` (8,000 main tests, 201 RAG tests, typecheck, lint, migration lint, and repository guards), GitLab contract/falsifier checks (100,800 partitions and 193 mutations), dirty-source controls (1,167 checks), and owned-resource controls (1,495 checks / 31 production reversions).
- The provider-parity fixture now includes the exact-source helper and CI ignore rules; it confirms nightly and drift orchestration without executing database commands.
- Harvey and AoP source migrations are merged to protected main; AoP production deployment remains manual and unplayed.
- The canonical ATC issue archive was incrementally refreshed from one complete updated-issues page and the changed issues' notes; the owner-only SQLite archive and dated snapshot passed integrity checks.

## In flight
- ATC source-guard repair is uncommitted in `/private/tmp/atc-verify-revision-exact-source`, branch `codex/verify-revision-exact-source`, based on MR !1 head `478741adf853f7bf6b34a8ab2ba1de1f1865e47b`. The integration checkout `/private/tmp/atc-current-920934` is clean on `codex/gitlab-cicd` at the same SHA; remote MR !1 targets protected `dev` and still points to that old head.
- Old pipeline 2944230760 is not evidence for the source fix: its `audit_marker_gate` failed, Semgrep remains pending, and database isolation/E2E remain unplayed. Do not retry its manual jobs.
- Dedicated runner config remains owner-only and uses 1.5-GiB services, 1 service CPU, 3-GiB/3-CPU jobs, concurrency one, and a separate 4-GiB build runner. Both Colima profiles report Broken and Lima has no running instance. The awake guard is running.
- Root migration DAG is at `migration-handoff/2026-10-11-gitlab-migration/migration-completion-dag-20261013.json` in Harvey.

## Next step
- Commit the locally verified source fix and obtain independent exact-head acceptance plus a refreshed full source-consumer census before pushing.
- After review, fast-forward the existing MR branch, refresh exact-head D-091 and pre-merge markers, and wait for automatic CI. Do not start database isolation or E2E until the dedicated runner is recovered with a verified clean PID/cgroup lineage and its service cap matches the source policy at 2 GiB.
- Run database isolation once after those gates pass; run E2E only if isolation passes. Merge MR !1 to protected `dev` only after required checks and both manual acceptance gates pass. Production deploys, schedules, and issue sweeps remain inactive.

## Blocked on user
- Nothing.

## Open questions
- Whether the single clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining the documented memory/PID headroom and cleanup conditions.
