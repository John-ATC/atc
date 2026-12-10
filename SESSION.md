# Session state — last updated 2026-12-09 23:10 CST

## Just completed
- Stage 2 of the GitHub move (#664): all three jobs run on GitHub-hosted runners after every push to `dev` (`.github/workflows/integration.yaml`). Integration run 48473134308 at 2e143e25:
  - `e2e_local` passed (#686, D-414).
  - `test_database_drift` passed for the RAG target only (#710, D-417); main not checked (#689).
  - `database_isolation`: six families accepted, cross-tenant failing (#698, D-416) — red by operator decision until #696.
- `dev` no longer requires an up-to-date branch (D-415, #690); reminder to turn it back on is on #665.
- CLAUDE.md and AGENTS.md now describe both of the above (#688, #709, #711).
- Closed with evidence: #656, #685, #708. Filed: #689, #696, #707, #712.
- GitHub environments: `local-e2e`; `isolation-tests` (dev + release/*, four Stripe test-mode secrets); `test-drift` (dev, one secret). Login `ci_drift_reader` exists on the RAG database with no table privileges.

## In flight
- Nothing uncommitted. Other sessions are working issues in parallel.

## Next step
- Stage 4, #666 (scheduled jobs). Read the issue and `docs/cicd/github-actions-port.md` first. Known requirement already noted there: any job that resets a remote database must set `ATC_SHARED_RAG_PROJECT_REF` (D-417), and stored URLs may carry no query parameters.
- Then stage 3, #665 (releases), last. Before it lands: turn the up-to-date requirement back on (D-415).

## Blocked on user
- #689: no main-app test database exists; the main half of the drift check waits on one (operator action in Supabase).
- #696: cross-tenant probe findings are application work; not scheduled. `database_isolation` stays red until then.

## Open questions
- #664 stays open for #689 and #696.
- picomatch suppression (#641) expires 2026-12-17: the CVE scan fails for every session after that unless handled.
- GitLab was never run with the stage 2 changes; its own variables still hold real provider keys (#707), and its nightly job will refuse remote resets until `ATC_SHARED_RAG_PROJECT_REF` is supplied.
- #708 was closed on the audits' confirmation, without a separate acceptance-verifier run.
- Sandbox `John-ATC/atc-ci-sandbox` holds diagnostic commits and four Stripe test secrets plus the drift secret; worktrees `stage2*`, `claude-md-*`, `no-strict`, `fix-708`, `github-*`, `session-1208`, `comparison-guards`, `protect-gate`, `gate-inputs` and local branches `sandbox/stage2*`, `probe/dind` are prunable.
- #680, #681, #684, #712 remain open follow-ups.
