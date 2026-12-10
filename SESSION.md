# Session state — last updated 2026-12-10 03:10 UTC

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
- "Hold 694 until I confirm prod env; attachments superadmin only" (the #702 attachment download route becomes
  superadmin-only; sent to the #702 fix agent).
- An hourly scheduled task "Resume issue sweep if stalled" fires into the supervisor session (operator asked for
  it after a usage-limit stall); disable it at wrap-up.
- NO CI file may be edited in this sweep (`.github/**`, `ci/**`, `.gitlab-ci.yml`).

## Just completed

- Merged and closed with evidence: PR #692 (`aa4da5fa`) → #441; PR #693 (`f82f44b4`) → #624, #659, #662,
  and #680 as partly done (remainder #705); PR #697 (`65871a0d`) → #614 as partly done (remainder #691).
- #526 closed as stale (verified), remainder #695. #560 was closed as stale, then REOPENED and labelled
  `blocked`: its ordering criteria rest on an integration test no GitHub job runs (#664).
- Remainder issues filed: #691, #695, #703, #705, #706 (from #608, needs pinned CI files).

## In flight (per batch; PR numbers are GitHub)

Ledger: `issue-sweep-ledger.json` at the repository root (container only), round 1.

| Batch | PR | Head | State | Next action |
| --- | --- | --- | --- | --- |
| settings-661 | #704 | 9d7b87c3 | verified, both markers posted | merge once gate re-run is green and Verify on dev `65871a0d` is not red; close #661 (met, 50/50 runs under load) |
| ci-608 | #700 | 54ab1569 | fix round 1 done | round-2 d091 + pre-pr + re-verify running; then merge; #623 close if met, #608 partly done with #706 |
| email-359 | #702 | 4a218d11 | fix round running | one must-fix (duplicate conversation on webhook redelivery); then d091 + pre-pr + defect re-audit and re-verify; #359 met, #559 partly done with #703 |
| observability-640 | #694 | 7201d25d | fix round 2 running | scrubber crash on real transaction events (blocking); round 3 is the cap; HOLD MERGE for the operator (see Blocked on user); file #640 remainder |
| tests-607 | #699 | 92345558 | fix round 2 running | round-3 audits (posting) + re-verify |
| db-610 | #701 | 66283553 | fix round running | re-audit + re-verify |
| money-616 | none yet | | executor running | audits + verifier when the PR opens (#616: reject zero-decimal currencies at input) |
| docs-646 | none yet | | executor running | pre-pr only if doc-only; verifier |
| admin-526, review-650 | | | parked | park comment on #650 at wrap-up |

## Next step

Finalize in this order as agents return: #704, #700, #701, #699, #702, then #616/#646 PRs; #694 only after
the operator answers. Wait for the Verify run on `dev` after each merge. Then wrap-up: one docs PR carrying
the MEMORY entries (from PR #697 and PR #702; assign D-numbers from `origin/dev` at that moment), the three
observed-voice lines in `docs/cicd/614-prod-schema-ahead-audit.md` (7, 9, 10), and the sweep digest.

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
- #694: operator ruled "Hold 694 until I confirm prod env". Finish its reviews, do NOT merge until the operator
  confirms production's environment passes the start-up check.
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
