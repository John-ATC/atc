# Session state — last updated 2026-12-10 01:50 UTC

Issue sweep (`/issue-sweep`, sync-token 9) in progress, round 1, phase `executing`. Supervisor ran in a cloud
container (session https://claude.ai/code/session_01JWcf1rFm8kzYHBswJ5WamJ). The ledger
(`issue-sweep-ledger.json`, repository root, gitignored) lives only in that container: if the container is
gone, this file is the record. Do NOT re-triage or re-ask for approval; resume from the table below.

## Operator approval and rulings (verbatim)

- Plan approval: "Go plus include tinfoil changes" / "Zero decimal currencies not allowed" / "That was supposed
  to say run book not tinfoil". Read as: go on the plan as posted; runbook fixes #624 #659 #662 #680 included
  (supervisor-written docs PR); #616 = reject zero-decimal currencies at input; other decisions take defaults.
- "Audit markers from Mac, agents.md edit approved. Don't edit any ci  files as they're being worked on in
  another session" — then, asked for an alternative so the operator is not the bottleneck: "Try option 1" =
  run the official `scripts/post-audit-comment.sh` in the container with the seven inherited `GIT_CONFIG_*`
  variables cleared for that one command. That works (see "Container facts").
- NO CI file may be edited in this sweep (`.github/**`, `ci/**`, `.gitlab-ci.yml`).

## Just completed

- **#441 merged and closed**: PR #692 squash-merged as `aa4da5fa`; issue closed with evidence comment.
- #526 closed as stale by its executor (already on dev, commit 8f375354), verified; remainder #695 open.
- #560 closed as stale by the email executor (verification of that close is running, see PR #702).
- Remainder issues filed by executors: #691 (from #614, operator policy decision), #695 (from #526),
  #703 (from #559).
- AGENTS.md line 23 edit (drop `/triage`) committed on the runbook branch (operator-approved).

## In flight (per batch; PR numbers are GitHub)

| Batch | Issues | PR / branch | State | Next action |
| --- | --- | --- | --- | --- |
| runbooks-624 | #624 #659 #662 #680 | #693 `docs/sweep-runbooks-624` | mr-open; pushed head `ff1eea7e`; **two local commits not pushed** (`1f3bcd25` scheduled-jobs wording, `de795608` AGENTS.md) in worktree `.claude/worktrees/runbooks-624` | push them (local verify under load has been timing out; static checks pass), update PR body, one scoped pre-pr re-review that posts its marker, re-verify #662/#680, file #680 remainder (nightly-test-db-migration.md steps 2 and 4), merge |
| observability-640 | #640 | #694 `feature/sweep-observability-640` head `7201d25d` | fix round 1 done; round-2 pre-pr clean; round-2 D-091: 4 warnings on PII-scrubber coverage and env registration (details in the review); acceptance re-verify running | fix round 2 for the scrubber; file remainder for #640 (criteria 1 and 3 need Sentry access; `instrumentation.ts` at app root may not be detected by Next 16 — operator question open) and an env-registration follow-up |
| email-fable-1 | #614 | #697 `feature/sweep-email-614` head `61d19300` (doc-only) | fix round 1 done; round-2 pre-pr clean (2 nits); fable re-verify running | on `met` for criterion 3: marker-posting pre-pr run, merge, close #614 as partial with remainder #691; prepend MEMORY entry (text was in scratchpad `memory-entry-614.md`; if lost, rewrite from the PR) |
| tests-607 | #607 | #699 `feature/sweep-tests-607` head `92345558` | round-2 audits clean; verifier: criterion 3 partial (bare `vi.useFakeTimers()` exempts a file but does not pin the date); fix round 2 running | re-audit both (posting markers) + re-verify, merge |
| ci-608 | #608 #623 | #700 `feature/sweep-ci-608` head `40f71b78` | fix round 1 running (MR-rule blind spots, census cells, top-level env exit, and CI `classification_guard` failure: a test reads `docs/testing/script-entry-census.md`) | re-audit + re-verify; file #608 remainder (delete ten legacy cases in `deploy-test-db-provenance.test.ts`: needs pinned CI files, not approved) and a follow-up to guard `scripts/check-policy-snapshot.ts` (pinned) |
| db-610 | #610 | #701 `feature/sweep-db-610` head `66283553` | fix round 1 running (`messages.user_id` read in `dob-estimate-reprompt-eligible.ts` hidden by an over-broad exception; `audit_log` read ignores error; comment-blanking not string-aware; 8 filter methods missed) | re-audit + re-verify, merge. Behaviour change to tell the operator: the credential-health banner starts reflecting decryption failures |
| email-359 | #359 #559 #560 | #702 `feature/sweep-email-359` head `4a218d11` | pre-pr clean, marker posted (1 warning: two hand-rolled UUID regexes duplicate `isUuid`); D-091 (opus), defect-reviewer and verifier running | fix round, re-audit; #559 closes partial with #703; executor's `memory_entry` to prepend after merge |
| settings-661 | #661 | `feature/sweep-settings-661` | executing | audits + verifier on its PR |
| docs-646 | #646 | `feature/sweep-docs-646` | executing | audits + verifier on its PR |
| money-616 | #616 | `feature/sweep-money-616` | executing | audits + verifier on its PR |
| invite-441 | #441 | #692 | **merged** | none |
| admin-526 | #526 | none | parked/terminal (closed stale, split #695) | none |
| review-650 | #650 | none | parked: needs a session on the operator's machine (evidence archive, MR intent text) | comment the park reason on #650 at wrap-up |

All PR branches are pushed; a lost container loses only the two unpushed runbook commits above and
in-progress agent work.

## Next step

Push the two runbook commits, then finalize PRs in this order as their agents return: #697, #699, #693, #701,
#700, #694, #702, then the three executing batches. After each merge wait for the Verify run on `dev` before
the next. Then fold-in round, wrap-up (issue trail, instruction-file ask, digest PR, ledger delete gate).

## Container facts a resumed supervisor needs

- GitHub GraphQL is blocked: use REST (`gh api repos/John-ATC/atc/...`). Merge with
  `PUT pulls/<n>/merge` (`sha`, `merge_method=squash`, explicit title and `Completed:` body).
- Node 24 at `/opt/node24/bin`. `pnpm verify` cannot start (private `verify-guard`): run
  `pnpm run verify:steps` with every `GIT_*` variable unset. Under load several tests hit time ceilings
  (#586 and others); CI on the PR is the authoritative run.
- Markers: reviewers post their own with the seven `GIT_CONFIG_*` variables cleared for that command. The
  publisher may exit 1 with "GitHub did not return the exact posted audit comment" after posting (the
  container appends a footer); confirm with one comment listing, never re-post. Then
  `POST actions/runs/<id>/rerun-failed-jobs` to re-run the gate.
- Reviewer and executor notes were in the container scratchpad (`batches/AUDIT-ENV.md`, `ENVIRONMENT.md`).

## Blocked on user

- #640: move `apps/main/instrumentation.ts` under `src/`? (Server-side Sentry may not start otherwise; moving
  it changes when env validation runs at boot.)
- #691: may the production database run ahead of the production build, and by how much?
- Fable weekly budget was never declared (default go taken; 4 fable dispatches so far).

## Open questions

- Two agent reports of possible security defects are unconfirmed and deliberately not described here (public
  repository). They are in the supervisor's conversation; confirm each, then use private security advisories.
- Follow-ups to file at wrap-up after dup-check: invitations POST uses one permission gate for four actions;
  `NEXT_PUBLIC_SENTRY_DSN` and build-time Sentry variables not in the env schema; the exact-commit production
  gate cannot verify a CLI-uploaded deploy; read-only production check of ai_cost marker drain
  (`needs-human-fix`); comment on #644 (RAG ledger not checked); `migrations.md` item 1 overstates what blocks
  a merge on GitHub; `prod-migration-apply.md` still names a GitLab merge-back MR; inbound reply with no
  linkage uses the most recent conversation where the design says create one (product decision).
- PR #700 adds tests asserting on `.gitlab-ci.yml`; the other session editing CI files may need to know.
- Instruction update pending operator approval at wrap-up: `docs/runbooks/migrations.md` item 6
  compatibility rule (waits on #691).
- #615/#630 look like duplicates; GitLab-era issues possibly overtaken: #565 #570 #571 #587 #588 #590 #591
  #598 #606.
