# Session state — last updated 2026-12-10 15:30 CST

## Just completed
- Stage 2 (#664): `e2e_local`, `test_database_drift` (RAG only, D-417) and `database_isolation` (green since #696 was fixed, PR #756, D-425) run on GitHub after every push to `dev`.
- Stage 4 (#666), PR #721, D-418: `.github/workflows/scheduled.yaml`.
  - Nightly RAG drift check: on. Proven by a manual run on `dev` (run 48487502068); no timer-started run seen yet.
  - `contract_canary`, `prod_drift`, `supabase_advisor`: built, off. Environments `contracts`, `prod-drift`, `supabase-advisor` exist, limited to `dev`, empty.
  - Failure of a scheduled job opens one issue per job ("Scheduled job failing: <job>", run link only).
  - Drift and advisor output is withheld from public logs; read a finding by running the check locally (commands in `docs/cicd/github-actions-port.md`).
- Stage 3 (#665), part 1, PR #753, D-424: `.github/workflows/release.yaml` (release branch from a green `dev` commit, tag with isolation gate, merge-back check, Inngest sync, manual RAG beta) and a token-expiry check. Environments `production` (dev + `release/*`, reviewer John-ATC, no admin bypass), `release-automation`, `beta-atc-rag` (dev), all empty.
- `CLAUDE.md`/`AGENTS.md` corrected (PR #743, operator-approved).
- Stale branch `feature/sweep-fold-719` deleted with operator approval: it had turned every Verify run red through the secret scan (#746, D-423).
- #696 closed (PR #756, D-425): `database_isolation` green on `dev` (Integration run 48578591963); a planted defect turns it red (sandbox run 48580856428). Follow-ups #749, #750, #751, #752; new P1 #758 (sub-host onboarding may skip the review queue), not fixed.
- Closed with evidence: #656, #685, #708. Filed: #689, #696, #707, #712, #731, #742, #746, #755.
- Scheduled task `atc-picomatch-recheck-2026-12-17` (local app, 2026-12-17 09:00 CST): operator-approved one-month extension of the #641 suppression if no fixed picomatch exists; nothing enforces the expiry mechanically.

## In flight
- Nothing uncommitted. Other sessions are working issues in parallel.

## Next step
- #742: check whether GitHub's timer has started `scheduled.yaml` (`gh run list --workflow scheduled.yaml --event schedule`).
- Stage 3 part 2 (#665): production deploy job behind Environment `production`, gated on Verify + `database_isolation` + `e2e_local` success for the exact commit, then Inngest sync and `tag_release`; include the #755 fix; split or adapt the pinned `ci/gitlab/deploy-production.sh` (GitLab release API calls). Settle first whether a CI `vercel deploy` reports its commit (`check-production-version.sh`). Then retire GitLab's release jobs and its job-token push. Do not start a release.
- Private draft advisory GHSA-q445-qcq4-p9c8: read it before planning the first release; its production check has not been run.

## Blocked on user
- Release token: create a fine-grained token (Contents: read and write on `John-ATC/atc`; steps in `docs/cicd/github-actions-port.md`, stage 3) and store it as `RELEASE_TOKEN` in Environment `release-automation`; then add `release_token_expiry` to `ATC_SCHEDULED_JOBS`.
- To switch on a scheduled job: store its secret in its environment, then add its exact name to the repository variable `ATC_SCHEDULED_JOBS` (comma-separated, no spaces).
  - `contract_canary`: `STRIPE_TEST_SECRET_KEY` and `ANTHROPIC_API_KEY_TEST` in `contracts`.
  - `prod_drift`: `SUPABASE_PROD_DB_URL` and `SUPABASE_RAG_PROD_DB_URL` in `prod-drift`; read-only logins that can read `supabase_migrations.schema_migrations`.
  - `supabase_advisor`: `SUPABASE_ACCESS_TOKEN` in `supabase-advisor` (`docs/runbooks/supabase-advisor-check.md`).
- #666: decided (agents audit and may merge clean Dependabot PRs); switching Dependabot on is a small follow-up PR (`open-pull-requests-limit`).
- #689 (no main test database).

## Open questions
- I merged #721 while the latest *finished* Verify run on `dev` was red (9de7bf71, another session's merge): my check read the newest run, which was still in progress, as not red. `dev` was green again two runs later (c8614b61, b5d8995a). When checking before a merge, take the newest run whose status is `completed`.
- #664 stays open for #689; #666 for switching Dependabot on and the three credentials; #665 for part 2.
- GitLab was never run with the stage 2 or stage 4 changes; its variables still hold real provider keys (#707).
- Sandbox `John-ATC/atc-ci-sandbox` holds diagnostic commits, demonstration issues 4-6, four Stripe test secrets and the drift secret; worktrees `stage2*`, `stage4*`, `claude-md-*`, `no-strict`, `fix-708` and older ones are prunable.
- #680, #681, #684, #712, #731 remain open follow-ups.
