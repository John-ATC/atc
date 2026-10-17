# Session state — last updated 2026-10-17 15:10 CDT

## Just completed
- **Light CI runner live.** Runner **57528452**, tag `owned-light`, own colima VM `gitlab-light` (2 CPU / 3 GiB), own config `~/.gitlab-runner/harvieux-light.toml` at `concurrent = 2`, own launchd service `harvieux-gitlab-light`. Registration token deleted after use.
- **MR !8 merged** (squash `789cb594`): `audit_marker_gate` + `secret_scan` routed to `owned-light`. MEMORY **D-392**. `cve_scan` and `contract_tests` were tried there first and OOM-killed (exit 137) mid-`pnpm install` — a 1200-MiB container cannot run it, so inheriting the default `before_script` disqualifies a job.
- **#580 root-caused, fixed and CLOSED — this was the real win.** A gitlab-runner worker parks on GitLab's **50s long poll** against *one* runner block; with `concurrent = 1` and three blocks in one process it could be parked on an idle block while another had queued work. `owned-linux` (57284963) now has its own process (`~/.gitlab-runner/harvieux-linux.toml`, one block) and launchd service `harvieux-gitlab-linux`. MEMORY **D-393**.
  - Inter-job idle **562s → 10s** (gaps `102,102,102,102,102,53` → `2,2,2,2,2,1`), same MR and job set: pipeline 2958481998 → 2958946384.
  - Independently recomputed union-of-intervals idle **1429s (68%) → 9s (2%)**; wall-clock **2112s → 545s**.
  - Vendor confirmation: `harvieux-ci.err.log` logged `Worker starvation bottleneck: 'concurrent' (1) < number of runners (2)`; the split process no longer does.
- **Runner topology is now three processes**, each serial internally: `harvieux-gitlab-ci` (owned-build-4g + owned-atc-isolation), `harvieux-gitlab-linux` (owned-linux), `harvieux-gitlab-light` (owned-light). No isolation guarantee changed — `owned-atc-isolation` is still serial.
- **#578's concurrency criterion is now actually achievable**: on pipeline 2958946384 `secret_scan` (light, 2–13s) overlapped `typecheck` (heavy, 0–39s), and `guards_build` overlapped `owned-linux` jobs. The issue was deliberately left open earlier because this had not been observed; re-check and close it against that pipeline.

## In flight
- This SESSION.md + MEMORY MR (`docs/session-post-light-routing`, MR !9). Doc-only, so the audit gate short-circuits. An empty trigger commit pushed during the #580 investigation was dropped before merge.

## Next step
- Close **#578** against pipeline 2958946384, which demonstrates the concurrency its criterion asked for. Then **#584** (same long-poll starvation still live between `owned-build-4g` and `owned-atc-isolation`, up to ~51s — the fix is the same split) and **#585** (runbook for the three-process topology). **#581** (doc-only MRs run the whole suite) is now much cheaper to live with: a docs pipeline is ~9 min, not ~35.
- **#579** stays open on one clause verifiable by config but not observed.

## Blocked on user (operator-pending pile)
- **ATC:** #571 RENOVATE_TOKEN + schedule; #570 `.github` removal go-ahead; #575 disposition rule for 112 stale-open recovered issues; runner rebind + play `database_isolation`/`e2e_local` on a dev pipeline.
- **Harvey:** #1384 `.github/workflows` deletion approval; #1383 OWASP watcher keep/retire + live test-project run; #1382 RENOVATE_TOKEN + schedule; #1381 operator-only tasks; 11 needs-reconciliation issues all operator-adjacent.
- **AoP:** #279 protection hardening; #283 README/LICENSE clause. #281 delivered; outcome now in D-393.
- **Funes:** run `/hooks` in Codex once to trust the new hooks.

## Process notes
- **Runner configs are host state, not repo files.** Nothing in this repo pins `~/.gitlab-runner/*.toml` or the launchd plists, so the three-process topology exists only on this machine and is invisible to CI review. That is what #585 is for; treat it as a real gap, not bookkeeping.
- **D-392 was rewritten on its unmerged branch** after OOM evidence changed the decision (restored from `dev`, re-prepended, so the merged diff was a clean prepend). Operator approved **as a one-off**; CLAUDE.md deliberately left unchanged.
- **`tests/unit/workflows/gitlab-ci-provenance.test.ts` fails reliably inside local `pnpm verify` and passes everywhere else — filed as #586.** Its `spawnSync` of `ci/gitlab/test-provider-parity.mjs` is killed at the 65s ceiling (`status: null`), three times in a row locally, while passing in isolation (42s, then 71.88s as load rose) and passing in CI `unit_tests` on every pipeline. It is a margin problem made worse by the #580 fix: more CI parallelism means more host contention for local runs. This MR was pushed with that failure outstanding under CLAUDE.md's pre-existing-failure exemption — the diff is three `.md` files and that test reads `.gitlab-ci.yml` and `ci/gitlab/*.sh`, so it cannot be the cause. CI is the gate here.
- Earlier in the session a commit was pushed on an unverified tree because `pnpm verify` and `git push` were not chained. Use `pnpm verify && git push`.
- Local `pnpm verify` competes with three colima VMs.

## Open questions
- Whether a clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining documented memory/PID headroom and cleanup conditions.
- **Light VM sizing.** Left at 2 CPU / 3 GiB. With `pnpm install` ruled out at 1200 MiB, `owned-light` can only ever serve bootstrap-free jobs, so `lint`, `typecheck` and `semgrep_source_analysis` are not candidates unless the cap rises. Note the payoff case has weakened: now that the heavy process is unblocked, the light runner saves far less than the split did.
- BattleScrum repo still on suspended GitHub — migrate?
- AoP #280: 36 issues remain (14 partial/absent, 10 operator/device, 3 epics, 9 weak evidence).
- Offsite copy of `~/.codex/issue-backups` (single-machine risk) — bundle with Harvey #1381.
