# Session state — last updated 2026-10-18 04:10 CDT

## Just completed
- **Doc-only MRs no longer run the heavy CI suite** — MR !19 merged (squashed `29ea9442`, merge `77d00adf`), **D-397**. On a merge request the eight heavy jobs run only when the diff touches a code path (`.code_change_rules`, a 33-glob allowlist); push pipelines on `dev`/`release/*` are unchanged.
  - Measured on MR !17 with an unchanged three-file diff, before and after: **10 jobs → 4**, summed job time **901s → 43s**, seconds on the shared serial `owned-linux` runner **585s → 23.6s**.
  - **Read elapsed, not GitLab's `duration`** — `duration` counts running time only and excludes queue. Elapsed (created → finished) went **606s → 323s**. Do not quote 596s → 38s: that compares a near-elapsed before-figure against an after-figure that hides a queue.
  - **The two runs were slow for different reasons, which is the whole point.** The before-run was gated by its *own* work: 585s of `owned-linux` running time inside a 606s pipeline, ten jobs serialising on one runner. The after-run does 43s of work in total and still took 323s elapsed, because `memory_guard` waited **297s for an unrelated pipeline** — the `dev` push created by this session's own merge of !19.
  - **So the speed-up is a range, not a number, and the range is wide.** Against a busy `dev` it was ~1.9x elapsed; with no external queue the same pipeline would have been roughly 26s against 606s, about 23x. The self-inflicted cost is gone for good; what remains is exposure to someone else's queue on the shared serial runner, which is #597. MR !20 ran **3 jobs in 15s elapsed**, but it both skipped `memory_guard` and happened to hit an idle runner, so it does not isolate either effect.
  - `memory_guard` (new, gated on the three MEMORY files) preserves `check:memory-decision-collision`, which lived inside the now-skipped `guards_build`. It ran and passed on the first real doc-only MR.
  - `classification_guard` (new, **ungated** on every MR) runs `ci/gitlab/test-docs-only-classification.mjs`. This is the load-bearing part: `changes:` cannot express "unless only documents changed", so the rule is a positive allowlist of code paths whose failure direction is silent.
  - Falsifiers **198 → 207**; contract partitions **302,400 → 1,209,600**; `verify.rb` ~2.5s → 11–14s.
- **MR !16 merged** (`ea9f1734`): the `resource_group` recommendation for #588 does not work — one group per job, and the isolation jobs are in different groups.
- **MR !17 merged** (squashed `77d0820c`, merge `5b42aca5`), **D-396**: an unmerged MEMORY entry may be corrected, by restore-from-`dev`-and-re-prepend only, plus six other CLAUDE.md corrections.
- **#581 closed** with the before/after above. Criteria 1, 2 and 4 met as written; the "help-screenshot guard still executing" criterion is **met by reclassification, not execution** — D-395 made `apps/main/content/help/**` code, so a help change is never a doc-only MR. That substitution is recorded in the closing comment as a judgement call, not a measurement.

## In flight
- Nothing in flight — clean checkpoint. This branch (`docs/session-state-2026-10-18`) carries only this file.

## Next step
- **#598** is the open question worth a decision: a **CI-only** MR (`.gitlab-ci.yml` + `ci/gitlab/**` and nothing else) still runs the full suite. Measured on pipeline 2959907324: `lint`, `cve_scan`, `contract_tests` and `guards_build` contribute nothing — **296s, 40% of 734s summed**. But only **90s** of that is on the critical path (`owned-linux` jobs sum to 508.2s against a 511s wall-clock); `guards_build`'s 205.7s runs on its own runner. My recommendation in the issue is **do nothing** — 18% bought with 7 of the 17 remaining pattern slots, a doubled partition space and a second silent-drift surface. That CI-only is the rarest MR shape here is a judgement from watching this repo, not something I counted.
- **#597: my "accept it" recommendation was wrong and is retracted, but do not over-read the replacement.** `memory_guard` *runs* in 23.6s, yet on pipeline 2960648857 it **queued 297s** on `owned-linux` — 92% of that MR's 323s elapsed. I had called it off the critical path; that was an artefact of reading `duration` instead of elapsed, and it was in fact the critical path. Option 1 (port `check:memory-decision-collision` to plain Node, override `before_script`, tag `owned-light`) is the sound design, because it removes the dependence on the contended runner by construction rather than by luck. **The argument is structural; the measurement is one queue on one pipeline**, observed when `dev` was busy with this session's own merge — close to a worst case, and arguably self-inflicted. How often a MEMORY-touching doc MR actually lands behind a `dev` push is **unmeasured**. The likeliest case is an MR opened straight after a merge, which is exactly what happened here. Worth sampling a few real doc MRs before spending the effort.

## Blocked on user (operator-pending pile)
- **#594 — rename the spec file whose name ends in a space** (`specs/HelpDocs/ Build Prompt — … (v1).md `). Specs are read-only and renames need permission. Until then `.gitlab-ci.yml` carries a one-file glob `"specs/**/*.md "` with a `NOT A TYPO` comment; deleting that line makes a change to the file skip the heavy jobs silently. Verified it does currently match: Psych preserves the trailing space, and GitLab matches with `FNM_PATHNAME|FNM_DOTMATCH|FNM_EXTGLOB`.
- **#588 — do not play `database_isolation` / `e2e_local` until settled.** Three heavy processes share one 6 GiB `gitlab-ci` VM, caps totalling ~11.5 GiB. The `resource_group` fix recommended earlier is impossible (see !16).
- **ATC:** #571 RENOVATE_TOKEN + schedule; #570 `.github` removal go-ahead; #575 disposition rule for 112 stale-open recovered issues; runner rebind + the manual isolation jobs (see #588 first).
- **Harvey:** #1384 `.github/workflows` deletion approval; #1383 OWASP watcher keep/retire; #1382 RENOVATE_TOKEN + schedule; #1381 operator-only tasks; 11 needs-reconciliation issues.
- **AoP:** #279 protection hardening; #283 README/LICENSE clause.
- **Funes:** run `/hooks` in Codex once to trust the new hooks.

## Process notes
- **The runner topology is host state.** `~/.gitlab-runner/*.toml` and `~/Library/LaunchAgents/harvieux-gitlab-*.plist` on this one Mac; no repo file references them. #585 covered this and is closed; `docs/runbooks/ci-runners.md` is the answer, corrected by MR !16.
- **Lint `.gitlab-ci.yml` server-side when it changes.** `verify.rb` proves the rules are internally consistent, not that GitLab accepts them. `changes: paths:` caps at **50**; the first D-397 attempt had 52 and produced two pipelines created `failed` with **zero jobs** — nothing ran and nothing said why. Use the plain syntax-only lint: a `dry_run` against a feature branch returns `valid: false` ("The pipeline did not run") even on a correct file, because `workflow:` only builds MR pipelines and pushes to `dev`/`release/*`.
- **Batch audit findings.** Each diff-changing commit stales both markers; !19 cost three audit rounds.
- **`pnpm verify` does not run the `ci/gitlab` suite** (#593) — run those explicitly when touching contract-pinned files.
- Chain `pnpm verify && git push`.

## Open questions
- Whether a clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining memory/PID headroom. Entangled with #588.
- **Light VM sizing.** 2 CPU / 3 GiB. With `pnpm install` ruled out at 1200 MiB, `owned-light` serves only bootstrap-free jobs — currently `secret_scan`, `audit_marker_gate`, `classification_guard`.
- **#596** — a Markdown file read at runtime or by a test, in a directory outside `CODE_TREES`, would classify as a document and skip the heavy jobs; `classification_guard` cannot catch it by design. The class is empty today.
- BattleScrum repo still on suspended GitHub — migrate?
- AoP #280: 36 issues remain. Offsite copy of `~/.codex/issue-backups` (single-machine risk) — bundle with Harvey #1381.
