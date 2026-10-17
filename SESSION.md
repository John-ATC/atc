# Session state — last updated 2026-10-17 16:05 CDT

## Just completed
- **CI runner topology rebuilt: four processes, one `[[runners]]` block each**, all heavy ones `concurrent = 1`. `harvieux-gitlab-ci` (owned-build-4g), `harvieux-gitlab-isolation` (owned-atc-isolation), `harvieux-gitlab-linux` (owned-linux), `harvieux-gitlab-light` (owned-light). MEMORY **D-393** (the diagnosis + first split) and **D-394** (the last pair).
  - Root cause: a gitlab-runner worker parks on GitLab Workhorse's **50s long poll** against *one* runner block, so `concurrent = 1` with several blocks in one process starves the others.
  - #580: inter-job idle **562s → 10s**; union-of-intervals idle **1429s (68%) → 9s (2%)**; pipeline wall-clock **2112s → 545s**.
  - #584: `guards_build` pickup **51s → 0s**, measured by retrying the *same job* on the same dev pipeline (17258298051 → 17258617748); the retried build then ran to success in 272s. The 51s was reproducible across five prior pipelines (51/51/42/76/48s).
  - The `Worker starvation bottleneck` warning is gone from every process.
- **MR !8 merged** (`789cb594`): `audit_marker_gate` + `secret_scan` routed to `owned-light` (D-392). The attempt that failed is the useful part — `cve_scan` and `contract_tests` were OOM-killed (exit 137) mid-`pnpm install`, so a 1200-MiB container cannot run it and inheriting the default `before_script` disqualifies a job.
- **MR !9 merged** (`9395eabd`): D-392/D-393 and session state.
- **#578 closed** with overlap evidence (pipeline 2958946384: `secret_scan` overlapped `typecheck` by 11s, `audit_marker_gate` by 4s) and remainder split to **#587**. **#580** and **#584** closed with evidence.

## In flight
- This MR (`docs/runner-isolation-split`): D-394 + session state. Doc-only, so the audit gate short-circuits.

## Next step
- **#588** is the one with a deadline attached: settle it *before* anyone plays `database_isolation` / `e2e_local`. Recommended fix is a dedicated `resource_group` containing `guards_build` plus the isolation jobs, which restores exclusivity without resizing the VM.
- Then **#585** (runbook for the four-process topology) and **#586** (the provenance test). **#581** is now much cheaper to live with. **#579** stays open on one clause verifiable by config but not observed. **#587** holds the aop/Harvey routing, whose payoff case has weakened considerably.

## Blocked on user (operator-pending pile)
- **#588 — do not play `database_isolation` / `e2e_local` until this is settled.** Three heavy processes share one 6 GiB `gitlab-ci` VM and their container caps now total ~11.5 GiB. The common pairs are fine (caps are ceilings, and `owned-linux` + `owned-build-4g` have overlapped for a while without an OOM); the risky pair is `guards_build` at its documented 4 GiB peak alongside the isolation jobs.
- **ATC:** #571 RENOVATE_TOKEN + schedule; #570 `.github` removal go-ahead; #575 disposition rule for 112 stale-open recovered issues; runner rebind + the manual `database_isolation`/`e2e_local` jobs (see #588 first).
- **Harvey:** #1384 `.github/workflows` deletion approval; #1383 OWASP watcher keep/retire + live test-project run; #1382 RENOVATE_TOKEN + schedule; #1381 operator-only tasks; 11 needs-reconciliation issues all operator-adjacent.
- **AoP:** #279 protection hardening; #283 README/LICENSE clause. #281 delivered; the outcome is in D-393/D-394, and the honest verdict is that the second runner was not the fix — the process split was.
- **Funes:** run `/hooks` in Codex once to trust the new hooks.

## Process notes
- **The whole runner topology is host state.** `~/.gitlab-runner/*.toml` and `~/Library/LaunchAgents/harvieux-gitlab-*.plist` on this one Mac. No repo file references them, no review sees them, and a disk loss takes the configuration with it. That is #585, and it matters more now that four processes encode a non-obvious rule. A timestamped pre-split backup of `harvieux-ci.toml` is in `~/.gitlab-runner/`.
- **#586: `tests/unit/workflows/gitlab-ci-provenance.test.ts` fails reliably in local `pnpm verify`** (three for three) while passing in isolation and in CI `unit_tests` every time. Its spawn is killed at the 65s ceiling; the happy path has crept 42s → 72s as host load rose. More CI parallelism means more contention for local runs — a direct, accepted cost of D-393/D-394. MR !9 was pushed with it outstanding under CLAUDE.md's pre-existing-failure exemption.
- **D-392 was rewritten on its unmerged branch** after OOM evidence changed the decision (restored from `dev`, re-prepended, so the merged diff was a clean prepend). Operator approved **as a one-off**; CLAUDE.md deliberately left unchanged.
- Chain `pnpm verify && git push` — a commit went out on an unverified tree earlier because they were separate.

## Open questions
- Whether a clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining documented memory/PID headroom and cleanup conditions. (Now entangled with #588 — the trial's exclusive-ownership assumption is exactly what the overcommit threatens.)
- **Light VM sizing.** Left at 2 CPU / 3 GiB. With `pnpm install` ruled out at 1200 MiB, `owned-light` can only serve bootstrap-free jobs, so `lint`, `typecheck` and `semgrep_source_analysis` are not candidates unless the cap rises.
- BattleScrum repo still on suspended GitHub — migrate?
- AoP #280: 36 issues remain (14 partial/absent, 10 operator/device, 3 epics, 9 weak evidence).
- Offsite copy of `~/.codex/issue-backups` (single-machine risk) — bundle with Harvey #1381.
