# Session state — last updated 2026-12-10 14:20 UTC

## Just completed
- Issue sweep 2026-12-10 is wrapped up. The durable record is `docs/sweeps/2026-12-10-issue-sweep.md` on `dev` (PR #754, merge 44a5b9dc), with decision-log entries D-419 to D-423.
- Totals from GitHub: the sweep closed 24 issues and filed 24. 18 pull requests merged (17 work PRs plus the digest); PR #738 closed unmerged (superseded by #741); PR #694 open.
- Last merges: #741 (#719), #744 (#681), #747 (#735), #754 (digest).
- The hourly "Resume issue sweep if stalled" scheduled task is disabled (not deleted).

## In flight
- PR #694 (#640, Sentry start-up and event scrubbing): open, head 0dda4370, on hold. Fourth review round ended with one must-fix from the defect review (query parameters are redacted by exact name only; marker comment on the PR). Branch `feature/sweep-observability-640`, worktree `.claude/worktrees/agent-aff7dd14732b2857b` in the cloud container.
- The sweep ledger (`issue-sweep-ledger.json`, cloud container only) was kept, not deleted, because #694 may get another round. Everything needed to continue is in the digest and on #640.

## Next step
- If the operator approves a fifth round on PR #694: dispatch a fix agent to switch query-parameter redaction to an allow-list and add the flat `user.ip_address` span attribute to the dropped keys; then `d091-reviewer`, `pre-pr-reviewer`, `defect-reviewer` and `acceptance-verifier` at the new head. Do not merge until the operator confirms the production environment.

## Blocked on user
- PR #694: fifth fix-and-review round, or close it; and the production-environment confirmation ("Hold 694 until I confirm prod env").
- Two private security matters reported in chat need the operator (a cloud session cannot create security advisories).
- Delete the merged sweep branches on GitHub (list in the digest, "Still open for the operator"); the cloud session's access refuses branch deletion.
- Decisions on #691, #729, #736, #739, #748, and whether a later sweep may include the supervised follow-ups #703, #706, #717, #718, #720, #723, #724, #725, #740.
- Mirror push to GitLab (`git fetch origin dev && git push -o ci.skip gitlab origin/dev:dev`) from a machine that has the `gitlab` remote; none was done from the cloud container.

## Open questions
- D-422 reads spec §23.6 "must-send" as "an unsubscribe never stops transactional mail" without an operator ruling.
- `apps/main/instrumentation.ts` validates the environment at start-up; with a variable missing every request fails. Already on `dev`; noted on #640.
- Digest nit: it says PR #700 "adds tests" asserting on `.gitlab-ci.yml`; #700 modified existing tests.
