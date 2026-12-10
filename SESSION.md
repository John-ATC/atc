# Session state — last updated 2026-12-10 00:45 CST

## Just completed
- Stage 2 (#664): `e2e_local`, `test_database_drift` (RAG only, D-417) and `database_isolation` (red until #696, D-416) run on GitHub after every push to `dev`.
- Stage 4 (#666), PR #721, D-418: `.github/workflows/scheduled.yaml`.
  - Nightly RAG drift check: on. Proven by a manual run on `dev` (run 48487502068); no timer-started run seen yet.
  - `contract_canary`, `prod_drift`, `supabase_advisor`: built, off. Environments `contracts`, `prod-drift`, `supabase-advisor` exist, limited to `dev`, empty.
  - Failure of a scheduled job opens one issue per job ("Scheduled job failing: <job>", run link only).
  - Drift and advisor output is withheld from public logs; read a finding by running the check locally (commands in `docs/cicd/github-actions-port.md`).
- Closed with evidence: #656, #685, #708. Filed: #689, #696, #707, #712, #731.
- Scheduled task `atc-picomatch-recheck-2026-12-17` (local app, 2026-12-17 09:00 CST): operator-approved one-month extension of the #641 suppression if no fixed picomatch exists; nothing enforces the expiry mechanically.

## In flight
- Nothing uncommitted. Other sessions are working issues in parallel.

## Next step
- Check that GitHub started the first timer run of `scheduled.yaml` (08:00 UTC daily) and that it passed.
- Then stage 3, #665 (releases). Before it lands: turn the up-to-date requirement back on (D-415). Read `docs/cicd/github-actions-port.md` first. Do not start a release.

## Blocked on user
- To switch on a scheduled job: store its secret in its environment, then add its exact name to the repository variable `ATC_SCHEDULED_JOBS` (comma-separated, no spaces).
  - `contract_canary`: `STRIPE_TEST_SECRET_KEY` and `ANTHROPIC_API_KEY_TEST` in `contracts`.
  - `prod_drift`: `SUPABASE_PROD_DB_URL` and `SUPABASE_RAG_PROD_DB_URL` in `prod-drift`; read-only logins that can read `supabase_migrations.schema_migrations`.
  - `supabase_advisor`: `SUPABASE_ACCESS_TOKEN` in `supabase-advisor` (`docs/runbooks/supabase-advisor-check.md`).
- #666: how a Dependabot pull request is audited and who merges it; Dependabot stays paused until then.
- CLAUDE.md and AGENTS.md still say the scheduled jobs are not ported and run nowhere (hosting paragraph, "Branches", "CI files"; also the line calling `database_isolation` and `e2e_local` operator-gated or manual). Wording proposed to the operator; needs approval.
- #689 (no main test database) and #696 (cross-tenant probe; keeps `database_isolation` red).

## Open questions
- I merged #721 while the latest *finished* Verify run on `dev` was red (9de7bf71, another session's merge): my check read the newest run, which was still in progress, as not red. `dev` was green again two runs later (c8614b61, b5d8995a). When checking before a merge, take the newest run whose status is `completed`.
- #664 stays open for #689 and #696; #666 for Dependabot and the three credentials.
- GitLab was never run with the stage 2 or stage 4 changes; its variables still hold real provider keys (#707).
- Sandbox `John-ATC/atc-ci-sandbox` holds diagnostic commits, demonstration issues 4-6, four Stripe test secrets and the drift secret; worktrees `stage2*`, `stage4*`, `claude-md-*`, `no-strict`, `fix-708` and older ones are prunable.
- #680, #681, #684, #712, #731 remain open follow-ups.
