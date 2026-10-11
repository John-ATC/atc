# Session state — last updated 2026-10-11

## Just completed
- Recovered ATC source/history and available issue evidence into private GitLab and durable local archives. Upstream GitHub metadata remains inaccessible; recovered issue states are historical and coverage is partial.
- Migration MR !1 source `fcd59ec5` passed all 11 automatic jobs and two independent source reviews. Its required database job failed during managed PostgreSQL startup before test families ran; browser E2E remains unplayed.
- Integrated the pinned-image startup repair, durable sanitized command/family diagnostics and measured resource evidence. Both database launch paths wait for final TCP readiness; browser cleanup verifies removal of owned anonymous data volumes. Invalid saved diagnostics are rejected and replaced with bounded failure evidence; mandatory helper invocation also handles filesystem aliases. Requested child limits remain explicit; actual shared-parent enforcement is measured separately.
- The existing main TEST database was restored on its unchanged free plan. Its actual read-only RLS and grants comparisons pass. A separate SQL-only RAG catalog target now has all 38 migrations within that TEST instance; all four read-only catalog comparisons pass. It does not provide Supabase Auth/API integration.

## In flight
- Private GitLab migration MR: https://gitlab.com/harvieux-enterprises-group/atc/-/merge_requests/1
- The supervisor owns combined local verification, two independent reviews of this integrated revision, updated review notes and hosted source acceptance.
- Both actual database isolation and browser E2E jobs must pass with required families, resource evidence and verified cleanup before protected `dev` merge.
- Default TEST drift needs separately verified main/RAG SQL targets and protected, narrowly scoped monitoring credentials. Credential publication is held until the new monitor no longer inherits schema-creation privileges. Both reset scripts now explicitly revoke PUBLIC CREATE while retaining PUBLIC USAGE and owner DDL; a narrowly reviewed live TEST permission correction and independent recheck remain. Existing database TEMP privileges are outside this change. No production database changes occurred.

## Next step
- Complete integrated verification and actual required source jobs. Verify the TEST catalog targets and default checks, then finalize the protected merge.

## Blocked on user
- Nothing for the current migration acceptance work. Production deployment authentication remains a separate activation requirement.

## Open questions
- Native GitLab issue #561 records the pre-existing LHCI configuration incompatibility; #562 records the historical RAG aggregation timestamp mismatch.
- Imported issue/PR states are historical evidence; preserve local archive versions during further work.
- Production deployments, schedules and issue sweeps remain inactive.
