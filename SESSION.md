# Session state — last updated 2026-12-10 06:20 UTC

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

- Merged and closed with evidence (8 PRs): #692 (`aa4da5fa`) → #441; #693 (`f82f44b4`) → #624, #659, #662,
  #680 partly (remainder #705); #697 (`65871a0d`) → #614 partly (remainder #691); #704 (`5961eaff`) → #661;
  #714 (`d5e5900c`) → #646; #701 (`47ee79ca`) → #610; #699 (`b2bbe242`) → #607.
- #526 closed as stale (remainder #695). #560 REOPENED and labelled `blocked` (needs #664).
- Issues filed by the sweep: #691, #695, #703, #705, #706, #716, #717, #718, #719, #720.
- More operator rulings: "Reject three-decimal currencies too" (#616: only two-decimal ISO-4217 currencies are
  accepted on write); "attachments superadmin only" (#702).

## In flight (per batch; PR numbers are GitHub)

Ledger: `issue-sweep-ledger.json` at the repository root (container only), round 1.

| Batch | PR | Head | State | Next action |
| --- | --- | --- | --- | --- |
| email-359 | #702 | 6404f35e | verified; three round-2 markers clean | merge queued (waits for Verify on dev); close #359 (met); close #559 partly done (remainder #703, follow-up #718) |
| ci-608 | #700 | 2a4db3de | verified; round-3 markers clean | merge queued behind #702; close #623 (met); close #608 partly done (remainder #706, see its 2026-12-10 comment) |
| money-616 | #715 | f1224926 | round 2: d091 clean, verifier met, pre-pr 1 must-fix | fix round 3 running (tests for the two line-item routes); then round-3 d091 + pre-pr, merge, close #616 (met; follow-up #720) |
| observability-640 | #694 | 90d50578 | ROUND CAP REACHED: defect review has 1 must-fix | STOPPED. Operator asked whether to allow a fourth round or park. Merge is held anyway until the operator confirms the production environment. Findings are not written here (public repo); they are in the supervisor's conversation |
| admin-526, review-650 | | | parked | park comment on #650 at wrap-up |

## Next step

Finalize #702, then #700, then #715 (wait for the Verify run on `dev` after each merge). Then wrap-up: one
docs PR carrying the MEMORY entries (PR #697 audit, PR #702 + superadmin ruling, PR #715 currency rulings;
assign D-numbers from `origin/dev` at that moment, D-416 and D-417 are taken), the three observed-voice lines
in `docs/cicd/614-prod-schema-ahead-audit.md` (7, 9, 10), leftovers in `docs/testing-quality-processes.md`,
and the sweep digest. Disable (do not delete) the hourly task "Resume issue sweep if stalled".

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

- #694: allow a fourth fix-and-review round (beyond the three-round cap), or park it? Separately: "Hold 694
  until I confirm prod env" still stands.
- #702: should attachment filenames in the inbound-email list also be hidden from reviewer and support roles?
- #640: move `apps/main/instrumentation.ts` under `src/`?
- #691: may the production database run ahead of the production build, and by how much?
- Fable weekly budget was never declared (default go taken).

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
