# Session state — last updated 2026-10-12 09:51 EDT

## Just completed
- Recovered the latest available ATC source and preserved its hosted issue/MR history in the local migration archive. GitHub remains unavailable; recovered statuses are historical and any field gaps stay disclosed.
- Kept private GitLab migration MR !1 as the active ATC destination. Its last observed source `850e5e76` had 11 automatic jobs pass; the database job stopped at `RESOURCE_BOUNDS` before test families, and the isolated browser job remained manual.
- Restarted only the dedicated `gitlab-ci` Colima profile after read-only checks found a persistent dying descendant. Fresh read-only evidence confirms the exact service parent is quiescent with zero current PIDs, descendants, denials, and active Docker containers. No database probe was run.
- Completed a bounded PID-limit contract census. Fixed the native probe's missing Docker-null failing-direction control: 66 offline controls and 8 production-removal falsifiers now pass. The pinned source commit/tree were verified in the nested ATC object database.
- Repaired the candidate resource-bound test contract in commit `2374fad42b9ed084e360f7d541e2d9861b509991` on local `codex/gitlab-cicd`: E2E null/absent PidsLimit receipt replay and final checks, ordinary-child invalid values, plus normalization/exact-128/launch-flag removal falsifiers. The focused suite passes 1478 controls and 31 production reversions; the integrated full `pnpm verify` gate passes. Independent exact-hash review accepted commit `d2ab23989a0cf7844d06fbd106219fb3bed47ec7` / tree `8808cdb9b2c59a84ad321f1e4182a6d0d1dab97f`. The authorized one-attempt native probe then stopped before source reads or container creation because inherited `GIT_PAGER` triggered the fail-closed environment guard. Its cleanup Docker listing was denied by the sandbox; a separate approved read-only Docker listing found no running containers and no probe-owned objects. The single-use claim was never created. Do not retry this probe; no native parser compatibility evidence was produced.

## In flight
- GitLab migration of Harvey, AoP, and ATC; Harvey and AoP protected migration MRs were merged and verified. ATC MR !1 still lacks passing database-resource and manual browser evidence.
- The native probe attempt failed before native work on the inherited environment guard. Exact review passed, but the one-attempt no-retry rule applies; the claim was not created and the probe did not run.
- Hosted dispatches remain paused. The source contract repair has passed the focused suite, full `pnpm verify`, and independent exact-head review. Do not dispatch or push while database-resource and manual browser acceptance remain unresolved. Keep source and issues archived locally.

## Next step
- Preserve the failed-before-native receipt and do not retry the one-attempt probe. Continue local migration handoff work. Before any future hosted push, resolve the specific TEST credential approval requirement and confirm a reviewed, passing ATC database-resource path; the manual browser test remains a separate acceptance gate.

## Credential transfer status
- The user explicitly authorized uploading `SUPABASE_TEST_DB_URL` and `SUPABASE_RAG_TEST_DB_URL` to the private GitLab ATC project’s protected `monitoring/test-drift` environment. No upload has occurred: values are absent from the local process environment and dotenv files, existing GitLab values are masked/hidden, and the Mac Passwords app is locked. Await owner unlock or owner-managed variable creation; never expose values in logs or chat.
- Production deployment authentication remains separate from CI migration.

## Open questions
- GitLab issue #561 records the existing LHCI incompatibility; #562 the historical RAG aggregation timestamp mismatch; #563 script alias handling; #564 diagnostic error classification; #565 reusable runner-profile preflight checks.
- The PID-limit census found and candidate tests address the E2E null normalization and ordinary-child exact-128 falsifier gaps. Independent review accepted the updated candidate. The remaining daemon-controller capability observation stays informational under the measured shared-parent policy.
- Production deployments, schedules, and issue sweeps remain inactive.
