# Session state — last updated 2026-10-11

## Just completed
- Recovered ATC source/history and available issue evidence into private GitLab and durable local archives. Upstream GitHub metadata remains inaccessible; recovered issue states are historical and coverage is partial.
- Migration MR !1 source `2bbd080c` passed all 11 automatic jobs and two independent source reviews. Its required database job passed PostgreSQL TCP readiness, then failed resource-counter parsing before any of the seven test families ran. The browser job remains unplayed; cleanup was not certified by the production helper.
- Integrated the pinned-image startup repair, durable sanitized command/family diagnostics and measured resource evidence. Both database launch paths wait for final TCP readiness; browser cleanup verifies removal of owned anonymous data volumes. Invalid saved diagnostics are rejected and replaced with bounded failure evidence; mandatory helper invocation also handles filesystem aliases. Requested child limits remain explicit; actual shared-parent enforcement is measured separately.
- The existing main TEST database was restored on its unchanged free plan. Its actual read-only RLS and grants comparisons pass. A separate SQL-only RAG catalog target now has all 38 migrations within that TEST instance; all four read-only catalog comparisons pass. It does not provide Supabase Auth/API integration.

## In flight
- Private GitLab migration MR: https://gitlab.com/harvieux-enterprises-group/atc/-/merge_requests/1
- A narrow counter-parser correction accepts bounded kernel identifiers, including dotted names, rejects duplicate unknown counters and preserves the existing required counters and output fields. Fresh owned-VM CPU rows reproduce the original parser incompatibility. The historical failing field was not retained, so the exact job cause still requires a fresh live run.
- The supervisor owns the affected-class census, combined local verification, two independent reviews of the corrected revision, updated review notes and fresh hosted acceptance.
- Both actual database isolation and browser E2E jobs must pass with required families, resource evidence and verified cleanup before protected `dev` merge.
- Default TEST drift needs separately verified main/RAG SQL targets and protected, narrowly scoped monitoring credentials. Both reset scripts now explicitly revoke PUBLIC CREATE while retaining PUBLIC USAGE and owner DDL. The reviewed live TEST correction and independent recheck passed: the monitor has no application-data access or application-schema CREATE privilege. Existing main-database TEMP privileges are disclosed and unchanged. Credential publication awaits specific authorization to upload the two TEST monitoring URLs into GitLab’s protected monitoring/test-drift environment. No production database changes occurred.

## Next step
- Complete integrated verification and actual required source jobs. Verify the TEST catalog targets and default checks, then finalize the protected merge.

## Blocked on user
- Specific approval to upload SUPABASE_TEST_DB_URL and SUPABASE_RAG_TEST_DB_URL into the private GitLab ATC project’s protected monitoring/test-drift environment. Automatic approval review required authorization naming these credentials and destination. Source verification and already-configured database/browser jobs continue independently.
- Production deployment authentication remains a separate activation requirement.

## Open questions
- Native GitLab issue #561 records the pre-existing LHCI configuration incompatibility; #562 records the historical RAG aggregation timestamp mismatch. #563 tracks the broader pre-existing script alias-handling class, with current caller protections documented.
- Imported issue/PR states are historical evidence; preserve local archive versions during further work.
- Production deployments, schedules and issue sweeps remain inactive.
