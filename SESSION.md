# Session state — last updated 2026-12-08 23:20 CST

## Just completed
- ATC move to GitHub (D-411, #663), stage 1. MR !46 merged (`9e5c0753`): `.github/workflows/verify.yaml` + `ci/github/` run the verify stage on GitHub-hosted runners. Three review rounds, 0 must-fix each. Proven in the scratch repo `John-ATC/atc-ci-sandbox`.
- `John-ATC/atc` exists on GitHub: **private, Actions disabled**, `dev` synced to `9e5c0753`, plus `main`, the `release/*` branches and tags as of 2026-12-08.
- `cross-spawn` (critical) and `ws` (high) fixed by overrides. `unzipper` GHSA-2756-j7rr-9464 suppressed for 90 days with operator approval (#670, expires 2027-03-08): the fixed 0.12 breaks `next build`.
- ATC has its own `gh` login folder, `~/.config/gh-atc` (John-ATC), set through `GH_CONFIG_DIR` in the main checkout's untracked `.claude/settings.local.json`. A session started in a worktree may not have it: check `gh api user --jq .login`.
- Follow-ups filed: #664 (integration/browser jobs), #665 (deploy/release), #666 (scheduled jobs; Dependabot or Renovate), #667 (rename `ci/gitlab/`, drift between the two pipelines), #668 (review-tally scripts), #669 (audit gate in a context a pull request cannot edit), #670 (remove the unzipper suppression), #671 (random failure in `test-owned-isolation.mjs`).

## In flight
- Issue import into `John-ATC/atc`: `~/.cache/atc-github-migration/import.py 663` (resumable; log `import.log` beside it). Verify when done: 663 issues, numbers equal GitLab iids, states and labels match, six placeholders. Then import #664 onward the same way.
- Local branch `docs/github-cutover` (worktree `.claude/worktrees/github-cutover`, NOT pushed, rebased on `9e5c0753`): CLAUDE.md, AGENTS.md, the runbooks, the agent prompts, the sweep commands, the PR template and `scripts/post-audit-comment.sh` ported to GitHub. It describes the post-cutover world, so it lands at cutover as the first GitHub pull request, not before.

## Next step
- Stages 2–4 of the port (#664, #665, #666), each proven in the sandbox repo, then the cutover checklist in `docs/cicd/github-actions-port.md`. If the operator chooses to cut over earlier, the GitLab mirror keeps running the deploy, integration and scheduled jobs meanwhile.
- **Until cutover: create no issue or pull request in `John-ATC/atc`** (issue numbers must keep matching GitLab), keep filing on GitLab, keep using `glab` and MRs. CLAUDE.md on `dev` is still the GitLab version and is correct until then.

## Blocked on user
- Cut over after stage 1 (now) or after stages 2–4.
- Dependabot or Renovate on GitHub (#666): `.github/dependabot.yml` starts opening pull requests the moment Actions is enabled.
- The picomatch suppression (#641) expires 2026-12-17.
- Production releases stay on the GitLab pipeline until #665; after cutover they are manual and operator-approved until it lands.
- The cause of the old GitHub account's suspension is still unknown (operator is working on it).

## Open questions
- A pull request on GitHub runs its own copy of the gate (#669). Policy until fixed: agents never merge a pull request from another repository.
- On a public repository anyone can file issues; `/issue-sweep` has no author filter of its own. The ported CLAUDE.md treats text from accounts other than `John-ATC` as untrusted.
- `pnpm verify` does not run `next build`; only `guards_build` does. The unzipper override passed verify and two reviews and failed the build. Worth adding the build to verify, or running `pnpm build` before pushing dependency changes.
- `gitlab-ci-provenance.test.ts` times out (90 s) when the machine is above about 2.5x core load (#586), which happens when an MR's own pipeline runs on the local runners during `pnpm verify`.
- `dev`'s pipeline on `9e5c0753`: verify jobs green; `test_database_drift` failed as it did on the previous `dev` pipeline (#645, TEST project unreachable); `database_isolation`, `e2e_local` and `deploy_rag_beta` wait on their manual gates.
- Scratch items to delete after cutover: repo `John-ATC/atc-ci-sandbox`; worktrees `.claude/worktrees/github-actions-port` and the `sbx` worktree in the 2026-12-08 session scratchpad.
