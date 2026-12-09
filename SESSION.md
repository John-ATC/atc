# Session state — last updated 2026-12-09 CST (after the post-cutover fixes)

## Just completed
- **ATC is on GitHub** (D-411, D-412; tracking #663). `github.com/John-ATC/atc` is public; `dev` requires the hosted `verify` check. Local remotes: `origin` = GitHub, `gitlab` = the old home, which receives a copy of every `dev` merge.
- #676 closed (PR #677): the comparison guards (migration collision, policy snapshot, decision-log collision, migration ledger) now fail closed on GitHub Actions as they did on GitLab.
- #673 (PR #678): the three scripts that enforce the audit gate on GitHub are on the operator-protected path list. Operator approved 2026-12-09.
- #674 (this PR, D-413): the seventeen legacy `*.yml` workflows moved to `ci/legacy-github-workflows/`; `verify.rb` fails on any `*.yml` in `.github/workflows/`. Operator approved 2026-12-09.

## In flight
- If the PR from `feature/move-legacy-workflows` is not merged, finish it; then close #674 and #673 with evidence (use `acceptance-verifier`), and check `gh api repos/John-ATC/atc/actions/workflows` lists no legacy workflow as active.

## Next step
- Stage 2 (#664, integration and browser jobs), then #666 (scheduled jobs, Dependabot or Renovate), then #665 (deploy and release) last. Prove each in the scratch repo `John-ATC/atc-ci-sandbox` first.
- After every merge to `dev`: `git fetch origin dev && git push -o ci.skip gitlab origin/dev:dev`.

## Blocked on user
- #679: which other files the audit gate depends on should join the operator-protected list.
- #666: Dependabot or Renovate. Dependabot version updates are paused meanwhile.
- The picomatch suppression (#641) expires 2026-12-17; the unzipper one (#670) on 2027-03-08.
- Whether to delete the scratch repo `John-ATC/atc-ci-sandbox` now or keep it for stages 2–4 (kept for now).
- Local scheduled tasks `atc-github-cutover-resume` and `atc-disable-legacy-workflows` are no longer needed once #674 is merged; delete both.
- The user's global `~/.claude/CLAUDE.md` still says every repo is on GitLab; it needs an ATC exception.

## Open questions
- A release run on GitLab leaves `main`, a `release/*` branch, tags and a merge-back that GitHub lacks. Rule until #665: copy those to GitHub as-is and make the merge-back a PR on GitHub (note on #665).
- A pull request runs its own copy of the audit gate (#669). Policy: never merge a pull request from another account on your own judgement.
- `pnpm verify` runs neither `next build` nor `ci/gitlab/test-docs-only-classification.mjs`; each caught a defect only on the hosted runner. Worth adding both.
- #680: five runbooks still describe the legacy workflow jobs as live; `prod-migration-apply.md` matters most.
- #681: `check-action-runtimes` does not scan composite actions under `.github/actions/`.
- `test_database_drift` fails on GitLab because the TEST Supabase project is unreachable (#645); it matters again in stage 2.
- Worktrees safe to prune: everything under `.claude/worktrees/` from the cutover (`github-actions-port`, `session-1208`, `github-cutover`, `comparison-guards`, `protect-gate`).
