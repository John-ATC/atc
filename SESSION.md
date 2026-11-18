# Session state — last updated 2026-11-17 22:30 EST

## Just completed

- **The seven process issues from 2026-11-11 (#631–#637).** Shipped as three MRs:
  - **!39** (supersedes !35): `audit_marker_gate` reads must-fix counts, with dismissals, edited-note rejection, and system notes ignored. Review stops after three rounds. MR template. Closed #631, #635, #637 and #628.
  - **!40**: operator-protected paths, enforced by a content-bound `Operator-Approved-Path:` trailer and judged by the base revision's checker. The merge method is now **semi-linear**, set via the API; squash confirmed. Closed #632 and #634.
  - **This MR**: `defect-reviewer`, acceptance checks on every issue-closing MR, escape tracing (`scripts/review-metrics.sh`), and `scripts/reviewer-cases.json` with a blind baseline replay. Implements #633 and #636, plus the D-408 wording correction.
- **Critical-CVE release (#638), D-406.** Production was on `next` 16.2.9 (an Image Optimization RCE). !36 moved to next 16.4.6, @sentry/nextjs 10.78 and zod 4. !37 fixed two silent Vercel build breaks. !38 added a test for the upload rule. The one pending production migration was applied, `SUPABASE_RAG_ANON_KEY` was added to atc-rag production, and **both apps were deployed to production with the Vercel CLI** from `64c00a8d`. Closed #638, #639 and #605 (remainder: #644).
- **Filed:**
  - #640: Sentry is never initialised.
  - #641: the picomatch suppression expires 2026-12-17.
  - #642: Preview env vars are missing.
  - #643: no guard against hosted-install breaks.
  - #644: no guard against the production ledger trailing.
  - #645: the TEST Supabase project is unreachable.
  - #646: stale testing doc.
  - #647 and #648: retroactive escapes, traced.
- **Memory:**
  - root `.env.local` `SUPABASE_DB_URL` now points at PRODUCTION;
  - zsh `PIPESTATUS` is empty, so never pipe a verify-and-push chain.

## In flight

- !41 (`feature/defect-review-escapes`, worktree `.claude/worktrees/mr3`): #633 and #636. Round 1 found 2 must-fix issues (a quoted marker satisfying a required audit; a new head dropping defect blockers), fixed in round 2. Round-2 audits and pipeline pending. After merge: close #633 and #636 with evidence. #636 criterion 5 waits on the operator's on-call answer (asked on #636).

## Next step

1. Merge this MR (semi-linear: rebase if `dev` moved, then re-audit). Read `dev`'s push pipeline after the merge; `test_database_drift` is red until #645 is fixed.
2. Close #633 and #636. Run `acceptance-verifier` first: the new rule applies.
3. Prune the worktrees: `.claude/worktrees/{cve,release,mr2,mr3}`, and the case checkouts under the scratchpad.

## Blocked on user

- **#645:** check the TEST Supabase project (`deqpogiehyqpuxdetxzj`) in the dashboard, then restore or recreate it.
- **#636 criterion 5:** the on-call rotation and contact list in `incident-response.md`.
- **#614 criterion 4:** may the production database run ahead of the production build, and by how much?
- **Local GitLab HTTPS credential:** it is rejected (`HTTP Basic: Access denied`), so `verify-guard` can't be fetched fresh. Fix with `! glab auth setup-git`.
- **GitLab release path:** it never ran and lacks about 10 CI variables (VERCEL_TOKEN, GITLAB_RELEASE_TOKEN, STAGING_PIPELINE_ENABLED, and others). Production releases are manual Vercel CLI until those exist (D-406).
- Carried over: #628 is done; #619 copy-sync (the portable sweep skill is at token 13, the repo at 9); #583; #426, #456 and #529.

## Open questions

- `/api/health` reports `commit: "unknown"` for CLI deploys, so D-385's exact-SHA check can't verify them.
- The defect reviewer's false-positive rate on clean MRs is unmeasured. Watch `scripts/review-rounds.sh` and the dismissal lists.
- `.claude/agents/defect-reviewer.md` only becomes dispatchable as `subagent_type: defect-reviewer` in sessions started after it merges. Until then, dispatch a general-purpose agent pointed at the profile.
