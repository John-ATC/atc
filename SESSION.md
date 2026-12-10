# Session state — last updated 2026-12-10 07:20 UTC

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

- Round 1 is finished except #694. Merged and closed with evidence (12 PRs): #692 → #441; #693 → #624, #659,
  #662, #680 partly (#705); #697 → #614 partly (#691); #704 → #661; #714 → #646; #701 → #610; #699 → #607;
  #702 (`9de7bf71`) → #359, #559 partly (#703, #718); #722 (`c8614b61`, fix for a red `dev`: #699's date guard
  flagged two literals added by #702); #700 (`042a38b7`) → #623, #608 partly (#706); #715 (`8118b1b6`) → #616
  (follow-up #720).
- #526 closed as stale (remainder #695). #560 REOPENED and labelled `blocked` (needs #664).
- Issues filed by the sweep: #691, #695, #703, #705, #706, #716-#720, #723-#730.
- Operator rulings so far: see the list above, plus "Reject three-decimal currencies too" and "attachments
  superadmin only".

## In flight (per batch; PR numbers are GitHub)

Ledger: `issue-sweep-ledger.json` at the repository root (container only). Phase `fold-in`, ROUND 2 (started
2026-12-10 07:15 UTC). Round-2 batches work issues this sweep itself filed (fold depth 1):

| Batch | Issues | State | Next action |
| --- | --- | --- | --- |
| fold-716 | #716 | executor running, branch `feature/sweep-fold-716` | criterion 1 only; criterion 2 (wire the banner or remove the function) is an operator choice; then d091 + pre-pr + verifier |
| fold-719 | #719 | executor running, branch `feature/sweep-fold-719` | unsubscribe links; criterion 5 (click a real link in a deployed environment) is operator-only; then audits + verifier |
| fold-730 | #730 | executor running, branch `feature/sweep-fold-730` | then audits + verifier |
| fold-docs | #705, #727, #728 | agent drafting a patch (`drafts/fold-docs.patch` in the container scratchpad) | supervisor applies it on `docs/sweep-fold-docs`, opens the PR (pre-pr review only), verifier |
| observability-640 | #640 / PR #694 at 90d50578 | STOPPED at the three-round cap with 1 must-fix | operator decides: fourth round or park. Merge held until the operator confirms the production environment. Findings are not written here (public repo) |
| admin-526, review-650 | | parked | park comment on #650 at wrap-up |

Not folded in (supervised, operator-only or needing a decision): #691, #695, #703, #706, #717, #718, #720,
#723, #724, #725, #726, #729.

## Next step

Finalize round-2 PRs as agents return (audits, verifier, merge one at a time, wait for Verify on `dev` after
each). Then wrap-up: one docs PR with the MEMORY entries (PR #697 audit; PR #702 + superadmin ruling; PR #715
currency rulings; D-numbers from `origin/dev` at that moment) and the sweep digest; consolidated
instruction-file ask; disable (do not delete) the hourly task "Resume issue sweep if stalled".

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

- Two confirmed security defects need PRIVATE security advisories created by the operator (the container's
  GitHub access cannot write advisories). Text is ready in the container scratchpad (`private/`). Not described
  here. One of them needs an auth-code fix: operator to say whether to start it as a supervised change.
- #694: allow a fourth fix-and-review round, or park? "Hold 694 until I confirm prod env" still stands.
- #702 follow-up: should attachment filenames in the inbound-email list be hidden from reviewer/support too?
- #716: wire the credential-health banner or remove the function? #729: unlinked inbound replies — most recent
  conversation or a new one? #640: move `apps/main/instrumentation.ts` under `src/`? #691: may the production
  database run ahead of the production build?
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
