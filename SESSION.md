# Session state — last updated 2026-10-11

## Just completed
- Recovered ATC source/history and available issue evidence into private GitLab and durable local archives. Upstream GitHub metadata remains inaccessible; recovered issue states are historical and coverage is partial.
- Migration MR !1 source `850e5e76` passed all 11 automatic jobs and two independent source reviews. Its required database job reached PostgreSQL TCP readiness, then rejected the witness filesystem observation. The pinned PostgreSQL image reports the human-readable name as UNKNOWN while its numeric kernel type is the expected cgroup2 value. None of the seven test families ran; resource and cleanup acceptance remain unproven, and the browser job remains unplayed. The earlier unbounded-service-PID failure is preserved as historical evidence.
- Integrated the pinned-image startup repair, durable sanitized command/family diagnostics and measured resource evidence. Both database launch paths wait for final TCP readiness; browser cleanup verifies removal of owned anonymous data volumes. Invalid saved diagnostics are rejected and replaced with bounded failure evidence; mandatory helper invocation also handles filesystem aliases. Requested child limits remain explicit; actual shared-parent enforcement is measured separately.
- The existing main TEST database was restored on its unchanged free plan. Its actual read-only RLS and grants comparisons pass. A separate SQL-only RAG catalog target now has all 38 migrations within that TEST instance; all four read-only catalog comparisons pass. It does not provide Supabase Auth/API integration.

## In flight
- Private GitLab migration MR: https://gitlab.com/harvieux-enterprises-group/atc/-/merge_requests/1
- The installed GitLab Runner does not support a direct service PID-limit setting. A dedicated service ancestor enforces 512 tasks, with a never-started carrier exposing only a read-only ancestor view to the build/helper. The source verifies the actual service witness ancestry, immutable identities, absolute-zero denial counters and continuity. The two affected jobs select a dedicated project runner and pinned rootless service image. The actual dedicated runner configuration passed independent acceptance and is active. The required database job observed parent512 and its sole descendant with zero PID denials, but rejected the separate service filesystem check. Full resource/runtime acceptance is still required.
- Integrated the numeric kernel filesystem-type repair at all three probe sites. Strict mount, device, ancestry, counter, baseline and cap checks remain required. A complete-path census and native full-probe compatibility checks precede fresh hosted dispatch. The supervisor owns combined local verification, independent reviews of this revision and its binding to the existing active runner, updated review notes and fresh hosted acceptance. The process-limit and maintenance failure-path censuses are preserved in the private migration kit. Existing CPU, memory, concurrency and privilege boundaries remain required.
- Both actual database isolation and browser E2E jobs must pass with required families, resource evidence and verified cleanup before protected `dev` merge.
- Default TEST drift needs separately verified main/RAG SQL targets and protected, narrowly scoped monitoring credentials. Both reset scripts now explicitly revoke PUBLIC CREATE while retaining PUBLIC USAGE and owner DDL. The reviewed live TEST correction and independent recheck passed: the monitor has no application-data access or application-schema CREATE privilege. Existing main-database TEMP privileges are disclosed and unchanged. Credential publication awaits specific authorization to upload the two TEST monitoring URLs into GitLab’s protected monitoring/test-drift environment. No production database changes occurred.

## Next step
- Complete integrated verification and actual required source jobs. Verify the TEST catalog targets and default checks, then finalize the protected merge.

## Blocked on user
- Specific approval to upload SUPABASE_TEST_DB_URL and SUPABASE_RAG_TEST_DB_URL into the private GitLab ATC project’s protected monitoring/test-drift environment. Automatic approval review required authorization naming these credentials and destination. Source verification and already-configured database/browser jobs continue independently.
- Production deployment authentication remains a separate activation requirement.

## Open questions
- Native GitLab issue #561 records the pre-existing LHCI configuration incompatibility; #562 records the historical RAG aggregation timestamp mismatch. #563 tracks the broader pre-existing script alias-handling class, with current caller protections documented. #564 tracks diagnostic error classification; #565 tracks reusable independent runner-profile preflight checks.
- Imported issue/PR states are historical evidence; preserve local archive versions during further work.
- Production deployments, schedules and issue sweeps remain inactive.
