# Session state — last updated 2026-12-09 CST (stage 2, browser job landed)

## Just completed
- **ATC is on GitHub** (D-411, D-412; tracking #663). `origin` = GitHub, `gitlab` = mirror that receives a copy of every `dev` merge.
- Post-cutover fixes, all merged and closed with evidence: #676 (PR #677), #673 (PR #678), #674 (PR #682, D-413), #679 (PR #683).
- **Stage 2, first job (D-414):** `e2e_local` runs on GitHub-hosted runners (PR #686, `.github/workflows/integration.yaml`). First run on `dev`: Integration run 48409148961, green, 58 passed and 27 skipped by the suite. It is not a required check.
- Dependabot chosen over Renovate (recorded on #666); updates stay paused until #666 settles how its PRs are audited.

## In flight
- Nothing in flight — clean checkpoint.

## Next step
- Stage 2 remainder (#664): `database_isolation`, then `test_database_drift`. Both are blocked on the operator (below).
- Then #666 (scheduled jobs), then #665 (deploy and release) last. Prove each in `John-ATC/atc-ci-sandbox` first.
- After every merge to `dev`: `git fetch origin dev && git push -o ci.skip gitlab origin/dev:dev`.

## Blocked on user
- **`database_isolation` secrets:** nine test-mode values GitLab marks hidden (Anthropic, OpenAI, Inngest event and signing keys, four Stripe test values, the GitHub App private key). Either the operator adds them to a GitHub Environment, or approves taking test-mode values from the local env file.
- **#685:** GitLab's `SUPABASE_RAG_TEST_DB_URL` names the live RAG project. `test_database_drift` is not ported until the operator picks an option there.
- Whether `e2e_local` should wait for approval instead of running on every `dev` push, and whether to keep the hosted-runner relaxations (D-414). Asked 2026-12-09, unanswered.
- `CLAUDE.md` says the integration and browser jobs "run nowhere automatically"; that is now wrong for `e2e_local`. Editing it needs the operator's approval.
- The picomatch suppression (#641) expires 2026-12-17; the unzipper one (#670) on 2027-03-08.

## Open questions
- The sandbox is private and cannot protect branches, so stage 1 can no longer be re-proven there without a token override, and stage 2 proofs carried two sandbox-only commits. Making it public would remove both limits.
- #684: the remaining Debian package pins in `ci/gitlab/install-tools.sh` can rot the way the Postgres client pins did.
- #645: the TEST Supabase project was unreachable from GitLab; check before porting `test_database_drift`.
- A release run on GitLab leaves `main`, a `release/*` branch, tags and a merge-back that GitHub lacks. Rule until #665: copy those to GitHub as-is and make the merge-back a PR on GitHub.
- #669: a pull request runs its own copy of the audit gate. Never merge a pull request from another account on your own judgement.
- #680: five runbooks describe the legacy workflow jobs as live. #681: `check-action-runtimes` does not scan `.github/actions/`.
- `pnpm verify` runs neither `next build`, `ci/gitlab/test-docs-only-classification.mjs` nor `ci/gitlab/test-e2e-github-key.mjs`; each caught a defect only on a hosted runner.
- Worktrees safe to prune under `.claude/worktrees/`: `github-actions-port`, `session-1208`, `github-cutover`, `comparison-guards`, `protect-gate`, `gate-inputs`, `stage2-probe`, `stage2`, `stage2-log` (after its PR merges). Sandbox `dev` points at a seeded-failure commit.
