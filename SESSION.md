# Session state — last updated 2026-12-09 21:35 CST

## Just completed
- Stage 2 of the GitHub move (#664), two of three jobs:
  - `e2e_local` live on hosted runners (#686), green on `dev`.
  - `database_isolation` live on hosted runners (#698, D-416), merged **red by decision**: six families pass, the live cross-tenant probe fails (#696). Four stored secrets only (Stripe test-mode, `isolation-tests` environment); other provider values are per-run; owned apps cannot reach real Inngest.
- `dev` no longer requires an up-to-date branch (D-415, #690). Reminder to turn it back on is on #665.
- CLAUDE.md hosting sentence corrected (#688); AGENTS.md step 6 corrected in the PR that carries this file.
- Drift job groundwork: login `ci_drift_reader` (no table privileges) on the RAG database; its address is the secret `SUPABASE_RAG_TEST_DB_URL` in the GitHub environment `test-drift` (dev only) and in the sandbox. Both drift checks print `[rag] no drift` with it.
- Issues filed: #689 (main test database unreachable), #696 (probe findings), #707 (provider inputs reach every child). Decisions recorded on #664, #665, #685, #689.

## In flight
- Nothing uncommitted. Other sessions are working issues in parallel; they were told to stay off `ci/gitlab/`, `ci/github/`, `.github/workflows/`, `docs/cicd/github-actions-port.md`.

## Next step
- Port `test_database_drift` to `.github/workflows/integration.yaml`, **RAG only** (operator decision on #689): environment `test-drift`, step sets `CI_ENVIRONMENT_NAME=monitoring/test-drift` (GitHub environment names with a slash break `gh secret set`), job output and the port doc must say the main half is not checked. Add the guard that makes `ci/gitlab/prepare-test-db.sh` refuse to reset the shared RAG database by project, not by variable name (#685 acceptance 3). Pinned files: refresh the contract. Prove in the sandbox with one seeded difference.
- Then: acceptance-verifier and close #685; update #664 (remaining: main half of drift, #689; cross-tenant family, #696).
- Then #666 (scheduled jobs), then #665 (releases) last.

## Blocked on user
- CLAUDE.md hosting paragraph still says "the other integration jobs (#664) ... run nowhere automatically"; `database_isolation` now runs. Needs approval to reword (it already points at the port doc for per-job status).
- #689: main-app test database is paused or deleted; restoring it is an operator action in Supabase.
- #696: application and probe work; not scheduled.

## Open questions
- #656: fixed in #698; acceptance-verifier returned `partial` on the strict wording (test drives the gate script, not the whole of `database-isolation.sh`). Check the first `dev` Integration run on f8ee1a7a (48464998818): if the job gets past the protected-ref gate there, close with that as evidence; otherwise split.
- The `database_isolation` job is red on every `dev` push until #696 is fixed; it is not a required check.
- picomatch suppression (#641) expires 2026-12-17: the CVE scan will fail for every session after that.
- GitLab was never run with the isolation changes; GitLab's own variables still hold real provider keys (see #707).
- Sandbox `John-ATC/atc-ci-sandbox` `dev` sits on a diagnostic commit; local branches `sandbox/stage2*` and worktrees `stage2*`, `claude-md-stage2`, `no-strict`, `stage2-log*`, `github-*`, `session-1208`, `comparison-guards`, `protect-gate`, `gate-inputs` are prunable.
- #680, #681, #684 remain open follow-ups from the cutover.
