# Session state — last updated 2026-10-12 01:42 EDT

## Just completed
- Recovered the latest available ATC source and preserved its hosted issue/MR history in the local migration archive. GitHub remains unavailable; recovered statuses are historical and any field gaps stay disclosed.
- Kept private GitLab migration MR !1 as the active ATC destination. Its last observed source `850e5e76` had 11 automatic jobs pass; the database job stopped at `RESOURCE_BOUNDS` before test families, and the isolated browser job remained manual.
- Restarted only the dedicated `gitlab-ci` Colima profile after read-only checks found a persistent dying descendant. Fresh read-only evidence confirms the exact service parent is quiescent with zero current PIDs, descendants, denials, and active Docker containers. No database probe was run.
- Completed a bounded PID-limit contract census. Fixed the native probe's missing Docker-null failing-direction control: 66 offline controls and 8 production-removal falsifiers now pass. The pinned source commit/tree were verified in the nested ATC object database.
- Repaired the candidate resource-bound test contract in commit `2374fad42b9ed084e360f7d541e2d9861b509991` on local `codex/gitlab-cicd`: E2E null/absent PidsLimit receipt replay and final checks, ordinary-child invalid values, plus normalization/exact-128/launch-flag removal falsifiers. The focused suite passes 1478 controls and 31 production reversions; the integrated full `pnpm verify` gate passes. Fresh exact-hash review is still pending.

## In flight
- GitLab migration of Harvey, AoP, and ATC; Harvey and AoP protected migration MRs were merged and verified. ATC MR !1 still lacks passing database-resource and manual browser evidence.
- The isolated native probe remains unexecuted. Its driver/preparation/proof must be rebound to the latest ATC candidate commit and reviewed independently on exact hashes before the one-time claim can be consumed.
- Hosted dispatches remain paused until the source contract repair passes full local verification and independent review. Keep source and issues archived locally.

## Next step
- Commit this session checkpoint, bind the native-probe driver and preparation to the resulting exact ATC candidate, rerun `pnpm verify`, then request independent exact-hash acceptance. Do not dispatch hosted jobs or consume the single-use probe claim before those gates pass.

## Blocked on user
- Specific approval to upload `SUPABASE_TEST_DB_URL` and `SUPABASE_RAG_TEST_DB_URL` into the private GitLab ATC project’s protected `monitoring/test-drift` environment. A prior generic approval did not name these credentials and destination, and automatic approval review rejected that upload.
- Production deployment authentication remains separate from CI migration.

## Open questions
- GitLab issue #561 records the existing LHCI incompatibility; #562 the historical RAG aggregation timestamp mismatch; #563 script alias handling; #564 diagnostic error classification; #565 reusable runner-profile preflight checks.
- The PID-limit census found and the candidate test commit addresses the E2E null normalization and ordinary-child exact-128 falsifier gaps. The remaining daemon-controller capability observation stays informational under the measured shared-parent policy.
- Production deployments, schedules, and issue sweeps remain inactive.
