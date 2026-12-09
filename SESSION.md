# Session state — last updated 2026-12-09 00:50 CST

## Just completed
- **ATC is on GitHub** (D-411, D-412; tracking #663). `github.com/John-ATC/atc` is public; `dev` is the default branch and requires the hosted `verify` check; `main` and `release/*` refuse force-pushes and deletion. Local remotes: `origin` = GitHub, `gitlab` = the old home.
- Issues `#1`–`#671` carry the same numbers on both hosts (first 663 checked independently for number, title, state and labels; comments and full bodies were not compared). New issues and PRs go on GitHub only.
- PR #672 merged (`7a958968`): CLAUDE.md, AGENTS.md, runbooks, agent prompts, sweep commands and the PR template ported to `gh`/PR; cutover recorded in `docs/cicd/github-actions-port.md`. Two review rounds, 0 must-fix at the end.
- Mirror proven: `git push -o ci.skip gitlab origin/dev:dev` updated GitLab `dev` and its pipeline (3173246380) was `skipped`.
- Full-history secret scan before going public (gitleaks 8.30.1, 1,859 commits): no real credential. Two encryption keys in the CI config are local-stack dummies; they were not compared against live Vercel values.
- `gh` for ATC: `GH_CONFIG_DIR=~/.config/gh-atc` (login `John-ATC`); set in the main checkout's untracked `.claude/settings.local.json`, so check `gh api user --jq .login` in a worktree session.

## In flight
- Follow-up PR from branch `feature/post-cutover`: `persist-credentials: false` on every checkout in `verify.yaml`, the public-repo rules copied into AGENTS.md, the parse test over every `ci/github/*.sh`, D-412. If it is not merged, finish it.

## Next step
- Stage 2 (#664, integration and browser jobs), then #666 (scheduled jobs, Dependabot or Renovate), then #665 (deploy and release) last. Prove each in the scratch repo `John-ATC/atc-ci-sandbox` first.
- After every merge to `dev`: `git fetch origin dev && git push -o ci.skip gitlab origin/dev:dev`.

## Blocked on user
- #673: add the GitHub gate scripts to the operator-protected path list (needs approval of the list change).
- #674: delete or move the seventeen legacy `*.yml` workflows (deletion/rename needs approval). Ten of them could not be disabled because GitHub has not registered them; an hourly local task (`atc-disable-legacy-workflows`) disables any that appears.
- #666: Dependabot or Renovate. Dependabot version updates are paused meanwhile.
- The picomatch suppression (#641) expires 2026-12-17; the unzipper one (#670) on 2027-03-08.
- Whether to delete the scratch repo `John-ATC/atc-ci-sandbox` now or keep it for stages 2–4 (kept for now).
- Two local scheduled tasks were created without a saved permission mode and may pause to ask: `atc-github-cutover-resume` (delete once this file shows the move complete) and `atc-disable-legacy-workflows`.

## Open questions
- A release run on GitLab leaves `main`, a `release/*` branch, tags and a merge-back that GitHub lacks. Rule until #665: copy those to GitHub as-is and make the merge-back a PR on GitHub (note on #665).
- A pull request runs its own copy of the audit gate (#669). Policy: never merge a pull request from another account on your own judgement.
- `pnpm verify` runs neither `next build` nor `ci/gitlab/test-docs-only-classification.mjs`; each caught a defect only on the hosted runner. Worth adding both.
- #676: on GitHub three comparison guards in `guards_build` (migration collision, policy snapshot, memory collision) warn and pass where on GitLab they fail, if the comparison breaks after a good fetch. Small fix, worth doing before stage 2.
- `test_database_drift` fails on GitLab because the TEST Supabase project is unreachable (#645); it matters again in stage 2.
- Worktrees safe to prune once the follow-up PR merges: `.claude/worktrees/github-actions-port`, `.claude/worktrees/session-1208`, `.claude/worktrees/github-cutover`.
