# Session state — last updated 2026-12-10 UTC (issue sweep, round 1 executing)

## Just completed
- `/issue-sweep` triage: 119 open issues, 13 dropped as never-triage, 4 restricted stubs skipped, 102 triaged.
- Operator approved the plan. Verbatim: "Go plus include tinfoil changes" / "Zero decimal currencies not allowed" / "That was supposed to say run book not tinfoil". Read as: go; runbook fixes #624 #659 #662 #680 included (supervisor-written docs PR); #616 is worked as "reject zero-decimal currencies at input"; every other decision takes its stated default.

## In flight
- Issue sweep round 1, phase `executing`. Ledger: `issue-sweep-ledger.json` at the repository root (gitignored, local to a cloud container).
- Executing: `email-fable-1` (#614, `feature/sweep-email-614`), `observability-640` (#640), `invite-441` (#441).
- Queued: `email-359` (#359 #559 #560, after `email-fable-1`), `admin-526`, `review-650`, `tests-607`, `ci-608` (#608 #623), `db-610`, `settings-661`, `docs-646`, `money-616`, `runbooks-624` (#624 #659 #662 #680, supervisor-written).
- In this container `pnpm verify` cannot start (the `verify-guard` wrapper is a private dependency it cannot fetch); executors run `pnpm run verify:steps` and say so in the PR.

## Next step
- On each executor return: update the ledger, run audits and the acceptance verifier on its PR, merge when green, then top up to 3 executing. Dispatch `email-359` only after `email-fable-1` returns.

## Blocked on user
- Nothing for the sweep right now.
- Carried over: `database_isolation` secrets; #685; the `e2e_local` approval question (D-414); the stale `CLAUDE.md` sentence on integration jobs; picomatch suppression (#641) expires 2026-12-17.

## Open questions
- Fable weekly budget was not declared; #614 was dispatched on the default.
- The 20 unsized issues were not investigated and carry no new label.
- #615 and #630 look like the same defect.
- Several GitLab-era issues may be overtaken by the GitHub cutover (#565, #570, #571, #587, #588, #590, #591, #598, #606).
