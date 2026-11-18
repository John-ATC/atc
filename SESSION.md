# Session state — last updated 2026-11-17 19:51 EST

## Just completed

- **The seven process issues from 2026-11-11 (#631–#637).** Shipped as three MRs:
  - **!39** (supersedes !35): `audit_marker_gate` reads must-fix counts, with dismissals, edited-note rejection, and system notes ignored. Review stops after three rounds. MR template. Closed #631, #635, #637 and #628.
  - **!40**: operator-protected paths, enforced by a content-bound `Operator-Approved-Path:` trailer and judged by the base revision's checker. The merge method is now **semi-linear**, set via the API; squash confirmed. Closed #632 and #634.
  - **!41**: `defect-reviewer`, acceptance checks on every issue-closing MR, escape tracing (`scripts/review-metrics.sh`), and `scripts/reviewer-cases.json` with a blind baseline replay. Closed #633 (remainder #650), #636 and #649, after an independent acceptance-verifier run. Its first live run found two real must-fix gate bypasses, both fixed before merge.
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
  - #650: score the alternatives to the third reviewer.
- **Memory:**
  - root `.env.local` `SUPABASE_DB_URL` now points at PRODUCTION (it was the test DB in July). Classify it by project ref before any use.
  - zsh `PIPESTATUS` is empty, so never pipe a verify-and-push chain. Redirect to a log and check the `exit 0` footer.

## In flight

Nothing in flight — clean checkpoint. `dev` is at `b9e27a63` plus this SESSION MR. All worktrees and case checkouts are pruned. The issue archive was refreshed at `atc-issues-state-20261118T003607Z.ndjson` (649 issues).

## Next step

No process work pending. Candidates, highest value first:
1. **#645.** Restore or recreate the TEST Supabase project. It needs the operator, and `dev`'s `test_database_drift` stays red until it's done.
2. **#640.** Sentry is never initialised, so production errors may be unreported. Check the Sentry dashboard first.
3. **#650.** Score the alternatives to the third reviewer, to settle D-409's judgment call.
4. **#643 and #644.** Mechanical guards for hosted-install breaks and ledger drift.
5. **#641.** Remove the picomatch suppression when 4.0.8 ships (expires 2026-12-17).

## Blocked on user

- **#645:** check the TEST Supabase project (`deqpogiehyqpuxdetxzj`) in the dashboard, then restore or recreate it.
- **#636 follow-up:** the on-call rotation and contact list in `incident-response.md`. The question is on #636.
- **#614 criterion 4:** may the production database run ahead of the production build, and by how much?
- **Local GitLab HTTPS credential:** it is rejected (`HTTP Basic: Access denied`), so `verify-guard` can't be fetched fresh. Fix with `! glab auth setup-git`.
- **GitLab release path:** it never ran and lacks about 10 CI variables (VERCEL_TOKEN, GITLAB_RELEASE_TOKEN, STAGING_PIPELINE_ENABLED, and others). Production releases are manual Vercel CLI until those exist (D-406).
- Carried over: #619 copy-sync (the portable sweep skill is at token 13, the repo at 9); #583; #426, #456 and #529.

## Open questions

- `/api/health` reports `commit: "unknown"` for CLI deploys, so D-385's exact-SHA check can't verify them.
- The defect reviewer's false-positive rate on clean MRs is unmeasured. Watch `scripts/review-rounds.sh` and the dismissal lists.
- `--check` still demands d091 on doc-only MRs (#630, pre-existing).
