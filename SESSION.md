# Session state — last updated 2026-11-17 23:38 CST

## Just completed

- **Release automation moved off `GITLAB_RELEASE_TOKEN` (MR !43, D-410).**
  - **Why:** the group's Premium trial ended on 2026-11-10. On the Free plan, `POST /projects/:id/access_tokens` returns 400 even for the Owner.
  - **`create_release_branch`** pushes `release/x.y.z` create-only with `CI_JOB_TOKEN`, resumes a branch already at the same SHA, and triggers its release pipeline (source `pipeline`).
  - **Trusted runs:** the rules and both integration gates trust the `pipeline` source only on protected `release/*`.
  - **`deploy_production`** creates the release with the job token.
  - **`release_merge_back`**, a new job, checks that `dev` holds the release or that a `merge-back/x.y.z` MR (cut from the tag) has merged.
  - **Review:** three rounds with d091, pre-pr and defect reviewers; round 3 was clean. The defect review caught triggered runs being rejected at runtime.
- **GitLab settings (operator-approved):**
  - Job-token Git push is enabled.
  - `release/*` branches and `v*` tags are protected for Maintainers (#653).
- **Throwaway sandbox project `harvieux-enterprises-group/atc-release-token-sandbox`.** It proved the job token can push to a protected branch, create-only push with the lease, trigger a pipeline (source `pipeline`, protected), and create a release with a protected tag. It still exists; deleting it needs operator OK.
- **Closed #652**, split, after an acceptance-verifier rating of partial. The remainders are #654 (Renovate) and #660 (README Premium assumptions).
- **Filed:**
  - #653: protect release/tags; done except the CLAUDE.md `main` wording.
  - #654: Renovate token dead.
  - #655: merge-back vs semi-linear.
  - #656: `database_isolation` always fails, because `childBase` drops ref vars; pre-existing since 035e4383.
  - #657: detect job-token pushes to `dev`.
  - #658: merge-back content check.
  - #659: stale runbook gates.
  - #660: README Premium assumptions.
  - #661: email-templates flake recurrence.
- **`dev` push pipeline 3082415467 on `4c534279`:**
  - `unit_tests` flaked (#661) and passed on retry.
  - `test_database_drift` is red (#645, pre-existing).
- **Memory:** `project_gitlab_free_plan.md` (auto-memory): the group is on the Free plan, so there are no project access tokens.

## In flight

Nothing in flight — clean checkpoint. `dev` is at `4c534279` plus this SESSION MR. The `reltok` worktree is pruned. The issue archive was refreshed at `atc-issues-state-*` (659 issues before #660/#661).

## Next step

No release work is possible until the blockers below clear. Candidates, highest value first:
1. **#656.** Forward `CI_COMMIT_REF_PROTECTED`/`CI_COMMIT_BRANCH` in `childBase`, with a test through `makeEnvironment`. Nothing deploys through GitLab without it.
2. **#657.** Detect job-token pushes to `dev`. This is the audit-gate bypass D-410 accepted.
3. **#645.** Restore the TEST Supabase project. That needs the operator, and staging plus `test_database_drift` depend on it.
4. **#654.** Decide Renovate's credential: bot account, Premium, or disable `dependency_updates`.
5. #640 (Sentry), #650, #658, #659, #660, #661.

## Blocked on user

- **#645:** check the TEST Supabase project (`deqpogiehyqpuxdetxzj`) in the dashboard.
- **GitLab release path variables:** `VERCEL_TOKEN` (create in the Vercel dashboard), `INNGEST_API_KEY` and `INNGEST_SERVE_URL`, the staging DB URLs, the E2E owner credentials, and `STAGING_PIPELINE_ENABLED`. `GITLAB_RELEASE_TOKEN` is no longer needed (D-410). Releases stay manual with the Vercel CLI (D-406) until these exist and #656/#645 are fixed.
- **#654:** the Renovate credential choice.
- **#653 remainder:** CLAUDE.md/AGENTS.md say `main` is updated by the production pipeline's auto-merge. `main` is only an orphan, unprotected root commit (995a6b01, 2026-05-16) off `dev`'s history, and the merge-back is now manual. Editing the instruction files needs operator approval.
- **Sandbox project deletion:** `atc-release-token-sandbox`.
- **#651:** the on-call answer.
- **#614 criterion 4:** may production DB run ahead of production code?
- Carried over: #619 copy-sync; #583; #426, #456 and #529.

## Open questions

- With job-token push on, any CI job can push to `dev` as the pipeline's user, unseen (D-410 accepted it; #657 tracks detection). Revisit if a bot account (#654) gets created anyway, since that account could also carry releases and let the setting go back off.
- `/api/health` reports `commit: "unknown"` for CLI deploys, so D-385's exact-SHA check can't verify them.
- The defect reviewer's false-positive rate on clean MRs is unmeasured. Watch `scripts/review-rounds.sh`.
- `--check` still demands d091 on doc-only MRs (#630, pre-existing).
