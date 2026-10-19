# Session state — last updated 2026-10-19 00:45 CDT

## Just completed
- **Doc-only MRs skip the heavy CI suite** — MR !19 (`29ea9442` / `77d00adf`), **D-397**. On a merge request the eight heavy jobs run only when the diff touches a code path (`.code_change_rules`); push pipelines unchanged. Measured on MR !17, same three-file diff either side: **10 jobs → 4**, summed job time **901s → 43s**. `classification_guard` runs **ungated** and asserts no tracked code path is unmatched — the allowlist's failure direction is silent, so that guard is the load-bearing part.
- **`memory_guard` moved to `owned-light`** — MR !21 (`c2de0184` / `5e0c1a60`), **D-398**, closing #597. Four runs on `owned-linux`: 21.7–25.5s of work behind **296.9/298.5/315.7/331.4s** queues. Five since the move: 5.3–6.8s behind 7.6–9.4s. **Reusable fact: Node 24 strips TypeScript types natively**, so a `.ts` guard needs no `tsx` and no `pnpm install` and can skip `bootstrap.sh` — the only thing keeping jobs off the 1200 MiB light runner (D-392). Catch: Node's ESM resolver needs an explicit `.ts` import extension, which tsx and vitest also accept. **Any other bootstrap-free `.ts` guard is now a candidate.**
- **`/issue-sweep` ledger fix** — MR !22 (`ea79a403` / `26b40ac4`), **D-399**, closing #599. The wrap-up no longer deletes the operator's only record; deletion is gated on a verified, pushed digest. The bigger find was unrelated: the re-entrancy rules put the generic RESUME above the `approval: null` check, contradicting the Phase 2/3 guard. The list is now ordered and total.
- **Spec rename** — MR !24 (`485d5b89` / `29cedbdb`), closing #594. Pattern count 33 → 32; the file classifies as a document in both classifiers.
- **Verify records host load** — MR !25 (`57b6c39a` / `5b286d0a`), refs #586. Every run prints cores, elapsed, start/peak/median/p95 load and peak-per-60s-bucket.
- **MR !16** (`ea9f1734`): the `resource_group` fix for #588 does not work — one group per job, isolation jobs in different groups. **MR !17** (`77d0820c` / `5b42aca5`), **D-396**. **MR !20** / **!23**: session state.
- **Closed:** #581, #594, #597, #599, #600 (duplicate of #586). **Opened:** #596, #598, #601, #602, Harvey #1430.

## In flight
- Nothing in flight — clean checkpoint. This branch (`docs/session-state-final`) carries only this file.

## Next step
1. **Two items handed back by the #600 agent** (subagents do not write shared files) — a session card is already proposed for both:
   - A **`docs/runbooks/ci-runners.md`** section on local verify sharing this host. #586's acceptance requires it; that file currently only links #586 under "Related".
   - A **MEMORY entry** at the next free D-number: ATC implements the load-annotation half of #586 and does **not** build the cross-repo lock. Rejected: the host-level lock (host state, four repos — the operator's call, proposed on Harvey #1429 with the **verify-vs-verify, not verify-vs-runner** correction); raising the 65s ceiling; capping vitest workers. Also records that #600 closed into #586, and that the "no assertion attached" triage key is wrong — the 11 failures *do* carry `expected null to be +0`, an assertion about a killed child's liveness.
2. **#601 — DECIDED: Option A** (operator, 2026-10-19; recorded in the issue description, not just a note). Move the agent trees (`.claude/**`, `.codex/**`, `.agents/**`) out of `.code_change_rules` and give `unit_tests` its own rule carrying them. +1 contract dimension (~+9s per code MR), zero cap pressure — **the 50-pattern cap is per-rule**, not a shared budget. `verify-audit-markers.sh`'s `CODE_TREES` is untouched, so both markers stay required.
   - **The part to get right:** the parity guard must assert *both* that the three trees are exempt from the shared list **and** that `unit_tests`' rule still contains them. Assert only the first and the exception becomes the silent hole it exists to close. Mutation-prove both directions.
   - `.agents/` has **zero tracked files** — it leaves the shared list with its siblings but matches nothing today. Say so in the MR so nobody later reads its presence as coverage.
3. **#602 — proposed `CLAUDE.md` additions, needs operator approval.** A decision-procedure review lens (every terminal state has a read branch; branches key on values something writes; the rule set is total; order specified where rules overlap; no verification step depends on what it verifies; each step re-entrant or says it isn't) and a cite-the-command-behind-every-number rule. Grounded in !22's nine rounds — four of which existed only because a fix of mine introduced a fresh defect, and the two most serious findings came from asking about the *invariant* rather than the diff. Also records that all nine rounds ran **Sonnet** and that D-317's escalation question was never asked.

## Blocked on user (operator-pending pile)
- **#602** — approval for the `CLAUDE.md` additions above. (#601's Option A call is made; implementation is open, not blocked.)
- **Harvey #1430** — which retain design is canonical for `/issue-sweep`. ATC keys on batch states; the shared portable copy uses a `ledger_retained` flag. **Both are at `sync-token: 8`, so the drift detector says "in sync" while the content differs.** Not something either side should settle alone.
- **#588 — do not play `database_isolation` / `e2e_local` until settled.** Three heavy processes share one 6 GiB VM, caps totalling ~11.5 GiB; the `resource_group` fix is impossible (see !16).
- **#586** — the host-level lock (Harvey #1429 is primary), the vitest worker cap, and the runbook paragraph.
- **ATC:** #570, #571, #575; runner rebind and the manual isolation jobs (see #588 first).
- **Harvey:** #1384, #1383, #1382, #1381, plus 11 needs-reconciliation issues. **AoP:** #279, #283. **Funes:** run `/hooks` in Codex once to trust the new hooks.

## Process notes
- **`duration` in the pipeline API excludes queue.** Reading it as wall-clock is what made me recommend accepting #597's cost, wrongly. Use `created_at` → `finished_at`, or `queued_duration` per job.
- **A check that reports a status is not a check that enforces it.** Three instances today: `echo "exit=$?" && git push` (pushed on a red verify — the `echo` always succeeds); `git ls-files | grep ' $'` as an acceptance criterion (git *quotes* odd paths, so it passes on a dirty tree — use `git ls-files -z | tr '\0' '\n'`); and a gate that verified a digest against the ledger counts it was derived from. Chain the real command, and prove the check can fail.
- **Claims generalised from a narrow sample were wrong three times**: "no heavy job reads `.claude/**`" (grepped only `.claude/commands`; `unit_tests` covers `.claude/agents` and `.claude/hooks`, proven by mutation); "eight verify runs today, all green" (cited only afternoon logs — 11 of 36 captures failed, two that morning); and the 50-pattern cap read as a shared budget when it is **per-rule** (3 jobs × 40 lints valid).
- **A new end state needs a matching read branch, keyed on something actually written** — and fixing one branch is not evidence the rule set is total. Four defects in !22 were found in the remedies, not the original.
- **Lint `.gitlab-ci.yml` server-side when it changes** — `verify.rb` proves internal consistency, not that GitLab accepts it. The 50-pattern cap is enforced only there, and exceeding it creates a `failed` pipeline with zero jobs. Use the plain syntax-only form; a `dry_run` on a feature branch falsely reports `valid: false`.
- **A comment-only `.gitlab-ci.yml` edit leaves the contract hash untouched** (`refresh-contract.rb` stores `YAML.safe_load` output).
- **Hold the tree still while an audit runs, and do not amend.** Editing mid-run makes the posting script refuse; amending breaks the reviewer's fast-forward. Both wasted rounds today. The marker script checks the **branch name**, not just the SHA, and needs the MR URL passed explicitly.
- **Batch audit findings.** !22 took nine rounds; every round found something real, but most were in prose describing the change rather than the change.

## Open questions
- **#596** — a Markdown file read at runtime or by a test, outside `CODE_TREES`, would classify as a document and skip the heavy jobs; `classification_guard` cannot catch it by design. The class is empty today.
- **`check:help-screenshots` is close to vacuous** — it reports `0 manifest shot(s), 0 image(s)` against 30 unfilled placeholders. It is the gate cited as the reason help content counts as code. Deserves its own issue before anyone leans on it.
- **Queue sampling is agent-skewed.** Everything behind D-398 comes from sessions working a stack of MRs. Sampler at `~/.cache/claude-raw-logs/atc/2026-10-18-light-sample.py`; re-run after a week of ordinary use.
- Light VM sizing (2 CPU / 3 GiB) — `owned-light` now serves `secret_scan`, `audit_marker_gate`, `classification_guard`, `memory_guard`. GoTrue 2-GiB trial, entangled with #588. BattleScrum still on suspended GitHub. AoP #280: 36 issues remain. Offsite copy of `~/.codex/issue-backups` — bundle with Harvey #1381.
