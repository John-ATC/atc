# Session state — last updated 2026-10-13 16:20 EDT

## Just completed
- Harvey and AoP source migrations are merged to protected `main`; AoP production deployment remains manual and unplayed.
- ATC MR !1 is the remaining migration gate. Its prior candidate `24b26d12cfec41c7e694f5560d1151e6f6788d72` passed all automatic checks, but database isolation failed GoTrue readiness and a same-head retry failed the PID-lineage baseline. E2E has not been played.
- Read-only review confirmed the dedicated runner's live owned-isolation profile uses a 1.5-GiB service cap, 1-CPU service, 3-GiB/3-CPU job, and concurrency one. The build-only runner profile remains separate.
- A scoped 2-GiB service-capacity trial is recorded in D-388. Independent review of candidate `75a58403` found that the runtime gate accepted a stale 1.5-GiB service limit and did not enforce the documented 256-MiB pre-auth headroom. D-389 records the correction: exact 2-GiB limit and a production headroom check, with regression controls for the old limit, exact boundary, one byte below policy, and a changed final-phase cap.
- Focused resource controls pass 1,495 checks / 31 production reversions on the current working tree. The parser requires `memory.events max`, the evaluator rejects missing or invalid counters, and baseline/final comparisons reject increments. Baseline-null falsifiers independently cover job and service; the direct evaluator guard has its own production reversion. Full `pnpm verify`, decision guard, Ruby contract validation (100,800 partitions), and focused resource suite passed on this working tree. Isolation controls pass 13 transport, 25 cleanup, and 76 negative controls.
- The canonical ATC issue archive was incrementally refreshed from one complete updated-issues page and all seven changed issues' notes (18 notes). Three issue versions and four note versions were new; the owner-only SQLite archive and dated snapshot passed integrity checks.

## In flight
- ATC branch `codex/gitlab-cicd` in `/private/tmp/atc-current-920934` contains the exact-limit/headroom, required memory-max counter, no-increment check, and its isolated absent/negative/fractional tests for both cgroups. The latest local candidate records 1,495 controls / 31 reversions and is not pushed; the remote MR still points at its prior SHA.
- GitLab MR !1 remains on remote head `24b26d12cfec41c7e694f5560d1151e6f6788d72`; its automatic jobs passed, database isolation failed, and E2E is manual. The runner reports online with no active project jobs, but local Colima profile `gitlab-ci` currently reports `Broken` and Lima reports no running instance. The previous cgroup observation with two dying descendants is historical; no current clean-lineage evidence is available and no job may run yet.
- Root migration DAG is in Harvey at `migration-handoff/2026-10-11-gitlab-migration/migration-completion-dag-20261013.json`.

## Next step
- The generated owner-only `ci-receipts/isolation-preparation.json` has been removed. Generated helper hashes, the full local gate, and CI contract pass for the current parser/tests. Publish only after independent reviews bind the exact candidate and the runner, audit-marker, and automatic-CI gates are satisfied; run database isolation once and E2E only if isolation passes.
- After acceptance, back up the owner-only runner config and change only the dedicated runner's service memory to 2 GiB, recover the `gitlab-ci` Colima VM, and verify the new boot ID plus clean PID/cgroup lineage. Publish the branch, refresh exact-head audit markers, and check automatic CI. Run one database-isolation trial only after the runner/config gates pass; do not run E2E unless database isolation passes.
- Re-run exact-head source audits/acceptance and current hosted automatic gates after publishing; merge MR !1 to protected `dev` only after database isolation and E2E pass.

## Blocked on user
- Nothing.

## Open questions
- Whether the single clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining the documented memory/PID headroom and cleanup conditions.
- Production deploys, schedules, and issue sweeps remain inactive.
