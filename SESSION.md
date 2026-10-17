# Session state — last updated 2026-10-16 23:55 CDT

## Just completed
- **Light CI runner is LIVE** (AoP #281 capacity plan; operator supplied the registration token this session). Runner **57528452**, tag `owned-light`, `run_untagged=false`, on its own colima VM `gitlab-light` (2 CPU / 3 GiB, `autoActivate:false`), own config `~/.gitlab-runner/harvieux-light.toml` at **`concurrent = 2`**, own launchd service `harvieux-gitlab-light` (caffeinate-wrapped, own builds dir + logs). A **second gitlab-runner process** was required, not a second `[[runners]]` block — `concurrent` is per-process, so `harvieux-ci.toml` stays at `concurrent = 1`; the heavy service was never restarted (PID 944 throughout).
- **Runner verified end to end**: ci-infrastructure pipeline 2957772853 ran two `owned-light` jobs simultaneously on 57528452 (started 0.6s apart, ~43s overlap), each asserting `memory.max == 1258291200`, cpu quota/period `== 1`, no docker.sock, no host mount. Throwaway branch deleted; ci-infrastructure `main` untouched. Registration token deleted from disk after use. Raw: `~/.cache/claude-raw-logs/ci-infrastructure/2026-10-16-owned-light-smoke.log`.
- **Routing trialled and narrowed (MR !8).** Four gates were routed first; `cve_scan` and `contract_tests` were **OOM-killed (exit 137)** partway through `pnpm install` in the 1200-MiB container and have been reverted to `owned-linux`. Only the two bootstrap-free gates — `audit_marker_gate`, `secret_scan` — stay on `owned-light`. `ci/gitlab/README.txt` gained the light-profile paragraph. MEMORY **D-392** records the rule that came out of it: inheriting the default `before_script` disqualifies a job from the light runner. Raw: `~/.cache/claude-raw-logs/atc/2026-10-16-mr8-light-failures.log`.
- **ATC #578 filed** with the per-job duration table and candidate analysis.

## In flight
- **MR !8** (`feature/owned-light-routing`) — open against `dev`. The commit was amended after the OOM finding, so both audit markers were staled and re-run. Needs: green pipeline with the two gates on 57528452, then squash-merge and close #578 with evidence. Nothing uncommitted on the branch.
- **MR !7** (`docs/sweep-fable-budget`, issue-sweep fable budget gate) — open, unrelated, touches no pinned file so it does not serialize against !8.

## Next step
- Confirm MR !8's pipeline is green with `audit_marker_gate` + `secret_scan` on runner 57528452 and everything else on 57284963 (retry `audit_marker_gate` once the audit markers are posted — notes don't trigger pipelines), then squash-merge and close #578 with evidence.

## Blocked on user (operator-pending pile)
- **MEMORY rewrite needs a ruling.** D-392 was committed, then rewritten on this unmerged branch after the OOM evidence changed the decision. It was restored from `dev` and re-prepended so the final state is a clean prepend, but CLAUDE.md says anything touching MEMORY.md is the operator's call. Nothing has merged.
- **ATC:** #571 RENOVATE_TOKEN + schedule; #570 `.github` removal go-ahead (proposal on issue); #575 disposition rule for 112 stale-open recovered issues; runner rebind + play `database_isolation`/`e2e_local` on a dev pipeline (manual jobs waiting).
- **Harvey:** #1384 `.github/workflows` deletion approval; #1383 OWASP watcher keep/retire + live test-project run; #1382 RENOVATE_TOKEN + schedule; #1381 operator-only tasks; 11 needs-reconciliation issues all operator-adjacent.
- **AoP:** #279 protection hardening; #283 README/LICENSE clause. (#281's capacity plan is delivered — light runner live and verified.)
- **Funes:** run `/hooks` in Codex once to trust the new hooks.
- *(Resolved this session: the GitLab web-login email verification that blocked the runner registration token.)*

## Open questions
- Whether a clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining documented memory/PID headroom and cleanup conditions. (Unchanged — the light runner does not touch this; `database_isolation` stays on `owned-atc-isolation`.)
- **Light VM sizing.** The operator chose 2 CPU / 3 GiB. With `pnpm install` ruled out at 1200 MiB, the light runner can only ever serve bootstrap-free jobs, so the realised saving is ~23s off a ~457s verify stage (~5%), not the ~16% projected with four jobs. The big critical-path jobs — `unit_tests` (133s), `gitlab_migration_validation` (126s) — are blocked only by resources, not by any self-assertion. A peer-sized second VM (3 GiB / 3 CPU) could take one of them and roughly halve the verify stage; host has headroom (10 CPU / 16 GiB).
- `lint` / `typecheck` / `semgrep_source_analysis` all inherit the default `before_script`, so they are NOT light-runner candidates under the D-392 rule unless the container cap rises.
- BattleScrum repo still on suspended GitHub — migrate?
- AoP #280: 36 issues remain (14 partial/absent, 10 operator/device, 3 epics, 9 weak evidence).
- Offsite copy of `~/.codex/issue-backups` (single-machine risk) — bundle with Harvey #1381.
