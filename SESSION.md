# Session state — last updated 2026-10-18 22:15 CDT

## Just completed
- **Doc-only MRs no longer run the heavy CI suite** — MR !19 (squashed `29ea9442`, merge `77d00adf`), **D-397**. On a merge request the eight heavy jobs run only when the diff touches a code path (`.code_change_rules`, a 33-glob allowlist); push pipelines on `dev`/`release/*` unchanged. Measured on MR !17 with an unchanged three-file diff: **10 jobs → 4**, summed job time **901s → 43s**.
  - `classification_guard` runs **ungated** on every MR and asserts no tracked code path is unmatched. This is the load-bearing part: `changes:` cannot express "unless only documents changed", so the rule is a positive allowlist whose failure direction is silent.
  - `memory_guard` (gated on the three MEMORY files) preserves `check:memory-decision-collision`, which lived inside the now-skipped `guards_build`.
  - Falsifiers **198 → 207**; contract partitions **302,400 → 1,209,600**.
- **`memory_guard` moved to `owned-light`** — MR !21 (squashed `c2de0184`, merge `5e0c1a60`), **D-398**, closing #597. Four runs on `owned-linux` took 21.7–25.5s of work behind queues of **296.9/298.5/315.7/331.4s**; four since the move took 5.3–6.8s behind 7.6–9.4s.
  - **The reusable fact: Node 24 strips TypeScript types natively.** `node foo.ts` needs no `tsx`, no transpile and no workspace install, so a `.ts` guard can skip `bootstrap.sh` — which is what keeps jobs off the 1200 MiB light container (D-392). The catch is Node's ESM resolver needs an explicit `.ts` import extension, which tsx and vitest also accept. **Any other bootstrap-free `.ts` guard is now a candidate for `owned-light`.**
- **MR !16** (`ea9f1734`): the `resource_group` recommendation for #588 does not work — one group per job, and the isolation jobs are in different groups.
- **MR !17** (squashed `77d0820c`, merge `5b42aca5`), **D-396**: an unmerged MEMORY entry may be corrected, by restore-from-`dev`-and-re-prepend only, plus six CLAUDE.md corrections.
- **MR !20** (`97b872cb`): session state.
- **#581 and #597 closed** with measured evidence; **#594, #596, #598** opened.

## In flight
- Nothing in flight — clean checkpoint. This branch (`docs/session-state-after-d398`) carries only this file.

## Next step
- **#598 is the open decision**: a **CI-only** MR (`.gitlab-ci.yml` + `ci/gitlab/**` and nothing else) still runs the full suite. On pipeline 2959907324, `lint`, `cve_scan`, `contract_tests` and `guards_build` contributed nothing — 296s of 734s summed — but only **90s** of that is on the critical path; `guards_build`'s 205.7s runs on its own runner. My recommendation in the issue is **do nothing**: ~18% bought with 7 of the 17 remaining pattern slots, a doubled partition space and a second silent-drift surface. Note that eight real CI checks are embedded as preambles inside the app-code jobs (`test-semgrep-fail-closed.sh` needs the semgrep binary, `test-gitleaks-fail-closed.sh` needs gitleaks, the `--consumers` variants need the app tree), so a naive "skip everything but `gitlab_migration_validation`" would silently drop them.
- **#594** needs the operator: rename the spec file whose name ends in a space.

## Blocked on user (operator-pending pile)
- **#594** — the spec rename. Specs are read-only; renames need permission. Until then `.gitlab-ci.yml` carries a one-file glob `"specs/**/*.md "` with a `NOT A TYPO` comment; deleting that line makes a change to that file skip the heavy jobs silently. Verified it does currently match — Psych preserves the trailing space, and GitLab matches with `FNM_PATHNAME|FNM_DOTMATCH|FNM_EXTGLOB`.
- **#588 — do not play `database_isolation` / `e2e_local` until settled.** Three heavy processes share one 6 GiB `gitlab-ci` VM, caps totalling ~11.5 GiB. The `resource_group` fix recommended earlier is impossible (see !16).
- **ATC:** #571 RENOVATE_TOKEN + schedule; #570 `.github` removal go-ahead; #575 disposition rule for 112 stale-open recovered issues; runner rebind + the manual isolation jobs (see #588 first).
- **Harvey:** #1384 `.github/workflows` deletion approval; #1383 OWASP watcher keep/retire; #1382 RENOVATE_TOKEN + schedule; #1381 operator-only tasks; 11 needs-reconciliation issues.
- **AoP:** #279 protection hardening; #283 README/LICENSE clause.
- **Funes:** run `/hooks` in Codex once to trust the new hooks.

## Process notes
- **`duration` in the pipeline API excludes queue.** Reading it as wall-clock is what made me recommend accepting #597's cost, wrongly. For elapsed use `created_at` → `finished_at`, or `queued_duration` per job. This cost two rounds of corrections across #581 and #597.
- **Lint `.gitlab-ci.yml` server-side when it changes.** `verify.rb` proves the rules are internally consistent, not that GitLab accepts them. `changes: paths:` caps at **50**; D-397's first attempt had 52 and produced two pipelines created `failed` with **zero jobs**. Use the plain syntax-only lint — a `dry_run` against a feature branch returns `valid: false` ("The pipeline did not run") even on a correct file, because `workflow:` only builds MR pipelines and pushes to `dev`/`release/*`.
- **A comment-only `.gitlab-ci.yml` edit produces an empty contract diff**, because `refresh-contract.rb` stores `YAML.safe_load` output and comments never reach the parsed structure. Confirmed by parsing both commits and comparing.
- **Hold the tree still while an audit agent runs.** Editing mid-run makes the posting script refuse and wastes the round.
- **Batch audit findings.** MR !21 took four rounds; every round found a real error, but all of them were in the *prose* describing the change, never in the change itself.
- **`pnpm verify` does not run the `ci/gitlab` suite** (#593) — run those explicitly when touching contract-pinned files.
- Chain `pnpm verify && git push`.

## Open questions
- **#596** — a Markdown file read at runtime or by a test, in a directory outside `CODE_TREES`, would classify as a document and skip the heavy jobs; `classification_guard` cannot catch it by design. The class is empty today.
- **Queue sampling is agent-skewed.** Every figure behind D-398 comes from two sessions working a stack of MRs. The sampler is at `~/.cache/claude-raw-logs/atc/2026-10-18-light-sample.py` with raw rows beside it; re-run after a week of ordinary use to confirm the queues are real rather than self-inflicted.
- Whether a clean 2-GiB service-capacity trial resolves GoTrue readiness while retaining memory/PID headroom. Entangled with #588.
- **Light VM sizing.** 2 CPU / 3 GiB. `owned-light` now serves `secret_scan`, `audit_marker_gate`, `classification_guard` and `memory_guard`.
- BattleScrum repo still on suspended GitHub — migrate? AoP #280: 36 issues remain. Offsite copy of `~/.codex/issue-backups` (single-machine risk) — bundle with Harvey #1381.
