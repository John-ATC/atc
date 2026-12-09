# GitHub Actions port — design and cutover checklist

Tracking issue: #663. Status: in progress — this file says what exists, what is proven, and what
is still to build. Update it as stages land; delete the checklist once cutover is done.

## Decision

ATC moves from `gitlab.com/harvieux-enterprises-group/atc` to `github.com/John-ATC/atc`, and CI
moves from the owned Mac runners to GitHub-hosted runners (operator, 2026-12-08). The repository
becomes public at cutover. GitLab stays as a mirror. aop, Harvey and ci-infrastructure do not move.

## Approach

The `ci/gitlab/*` helpers are mostly host-neutral: they read `CI_*` variables and run in a pinned
image. So the port reuses them instead of rewriting them.

- `ci/github/env.sh` maps the Actions context onto the `CI_*` names the helpers read.
- `ci/github/before.sh` is the GitLab `before_script`, one step per job.
- `.github/actions/setup-job` runs both after checkout.
- `.github/workflows/verify.yaml` holds the jobs. Each runs its GitLab namesake's commands in the
  same image (`node:24-bookworm`, same digest).
- Only what truly differs is ported: the audit gate (`ci/github/verify-audit-markers.sh`), its
  publisher (`ci/github/post-audit-comment.sh`) and job selection (`ci/github/classify.mjs`,
  which reads the allowlists out of `.gitlab-ci.yml`).

While both pipelines exist, a change to a job's commands belongs in both `.gitlab-ci.yml` and the
workflow. Nothing checks that yet.

### Differences that matter

| Topic | GitLab | GitHub |
| --- | --- | --- |
| Audit notes | MR notes, single-member private project | PR comments; the gate keeps only comments from the repository's owner or a collaborator (`OWNER`/`COLLABORATOR`: on a user-owned repository, exactly the accounts that can push), because the repository is public |
| Diff base | `diff_refs.base_sha` | merge base with the target's current tip, fetched in the job and by the publisher |
| Skipping heavy jobs on doc-only changes | `rules: changes:` | `classify` job outputs; one required check, `verify`, fails if any needed job failed or the classifier did not finish |
| Unrebased merges | semi-linear merge method | branch protection: "require branches to be up to date" (to configure) |
| New workflow files | — | `.yaml`. The seventeen GitHub-era `*.yml` files, the migration record `ci/gitlab/verify.rb` pins, live in `ci/legacy-github-workflows/`, where GitHub never reads them; `verify.rb` fails if any `*.yml` appears in `.github/workflows/` |
| `@harvieux/verify-guard` | installed with the job token | not installed (optional dependency, private GitLab repo); no CI job calls it |

## Stages

1. **Verify stage** — built: thirteen jobs ported from GitLab, plus `classify`,
   `github_port_tests` and the `verify` gate. Observed on hosted runners in
   `John-ATC/atc-ci-sandbox` (a private scratch repository, so the links work only for its owner):
   - push run 48225444770: every job that runs on a push passed.
   - pull request #1 (documents only), run 48224155347: heavy jobs skipped; `audit_marker_gate`
     failed with no marker, failed again with an undismissed must-fix finding, and passed after
     `post-audit-comment.sh --dismiss` and a re-run of the job.
   - pull request #2 (this port's whole diff), run 48227298010: `memory_guard` passed;
     `classification_guard` and `dependency_review` failed for real reasons, both fixed in the
     same change (a test that looked like a document reader; three high-severity advisories).
   Not observed: a pull request from a fork, and `persist-credentials: false` (see below).
2. **Integration and browser** (`database_isolation`, `test_database_drift`, `e2e_local`) — not
   built. Needs a Docker service and a decision on `owned-resource-bounds.mjs`, which asserts the
   owned runner's cgroup caps. Serialise with `concurrency:` in place of `resource_group`.
3. **Deploy and release** (`deploy_rag_beta`, `deploy_staging`, `deploy_production`,
   `release_merge_back`, `create_release_branch`, `inngest_sync`) — not built. Manual gates become
   Environments with required reviewers; the release, branch push and merge-back check need the
   GitHub API instead of the job token.
4. **Scheduled** (`nightly_full_test`, `contract_canary`, `prod_drift`, `supabase_advisor`,
   `dependency_updates`) — not built. Dependency updates: Dependabot or Renovate, to decide.

## What the gate does not cover

On a pull request GitHub runs the workflow, and every script it calls, from the pull request
itself. Only `check-protected-paths.sh` is taken from the base revision. So a pull request can
rewrite its own `verify` job or delete the author filter and still show a green check. GitLab had
the same residual (D-409), but there every merge request came from the one member; a public
repository accepts pull requests from anyone. What stands in for a technical control:

- Only `John-ATC` can merge, and the agents never merge a pull request whose head is in another
  repository. An outside contribution is reviewed by the operator and re-pushed to a branch here.
- Workflow runs from outside contributors need the operator's approval before they start
  (repository setting, cutover checklist).
- A fork's run gets a read-only token and no secrets.

Moving the gate to a trusted context is #669.

## Cutover checklist

Cut over on 2026-12-09, after stage 1 only, by operator decision: no release is planned, so the
release automation (#665) is ported last. Until then a release is started on the GitLab pipeline
by the operator. GitLab no longer verifies merges: each merge to `dev` is copied there with
`git push -o ci.skip`.

- [x] Import GitLab issues created since the first import, in order, before any pull request is
      opened in `John-ATC/atc` (issues and pull requests share one number sequence). `#1`–`#671`.
- [x] Sync `dev`, `main`, `release/*` and tags.
- [x] Enable Actions. A legacy `*.yml` workflow cannot be disabled until GitHub registers it. Seven
      registered when the first pull request opened and were disabled then (ci, codeql,
      dependabot-automerge, dependency-review, deploy, e2e, pr-audit-section-check); no secret
      exists in the repository, so none could deploy.
- [x] The other ten (eight scheduled, plus inngest-sync and release) were still unregistered after
      the first merge to `dev` (#672), so they could not be disabled. #674 moved all seventeen to
      `ci/legacy-github-workflows/`, outside the directory GitHub reads, so none can register or run.
- [x] Dependabot version updates paused (`open-pull-requests-limit: 0`) until #666.
- [x] Actions settings: workflow token read-only by default; approval required for workflow runs
      from all outside collaborators.
- [x] Make the repository public.
- [x] Branch protection: `dev` requires the check `verify` and an up-to-date branch. `main` and
      `release/*` only refuse force-pushes and deletion, because releases still arrive from
      GitLab as plain copies until #665.
- [x] Port CLAUDE.md, AGENTS.md, the runbooks and the agent prompts from `glab`/MR to `gh`/PR.
- [x] `persist-credentials: false` on every `actions/checkout`. The two target-branch fetches
      (`ci/github/env.sh`, `ci/gitlab/comparison-base.sh`) needed the stored token while the
      repository was private and need nothing now that it is public.
- [x] Point `origin` at GitHub (remote `gitlab` = the old home); keep GitLab as a push mirror.
      GitLab `dev` accepts pushes from Maintainers. The first mirror push (#672's merge,
      `7a958968`) created GitLab pipeline 3173246380 with status `skipped`.
- [ ] Stages 2–4 (#664, #665, #666). Actions secrets come with them (names starting `GITHUB_` are
      not allowed there; the four `GITHUB_APP_*`/`GITHUB_REPO_*` variables need new names).
- [ ] Delete `John-ATC/atc-ci-sandbox`.
- [ ] After a quiet period: remove the legacy workflows, `.gitlab-ci.yml` and the GitLab-only
      contract checks, and rename `ci/gitlab/` (needs operator approval: renames and deletions).

## Tests

`ci/github/test-github-port.mjs` (job `github_port_tests`) covers what has no GitLab namesake to
inherit tests from: the change classifier, the comment-author filter in front of the audit gate, and
the event mapping in `env.sh`. Everything else the jobs run is a `ci/gitlab/*` helper with its own
tests. The publisher (`post-audit-comment.sh`) and the gate script (`verify-audit-markers.sh`) have no
unit test: the sandbox runs above are their only proof.

## Follow-ups

- #664 — stage 2: integration and browser jobs.
- #665 — stage 3: staging/production deploy and release automation. Until it lands, a production
  release is manual and operator-approved (D-411).
- #666 — stage 4: scheduled jobs; Dependabot or Renovate.
- #667 — after cutover: rename `ci/gitlab/` and retire `.gitlab-ci.yml`, or guard against drift.
  `ci/github/classify.mjs` reads its allowlists from `.gitlab-ci.yml`, so retiring that file moves them.
- #668 — port `scripts/review-rounds.sh` and `scripts/review-metrics.sh`.
- #669 — run the audit gate from a context a pull request cannot edit.
