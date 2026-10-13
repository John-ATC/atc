# Session state — last updated 2026-10-13 11:20 EDT

## Current migration status
- Harvey and AoP source migrations are merged to protected `main`. Harvey's migration pipeline passed. AoP's exact-main pipeline passed source tests/build, edge functions, dependency audit, source security, and the local Supabase migration/type comparison. AoP production deployment remains manual and unplayed.
- ATC merge request !1 targets protected `dev`. The last accepted source-review parent is `078ccfa4c08ec9b5827819512167f0c9a5069efb`; the current local feature-branch tip is `60aea02b70930b37dc3ce1a091e6669e08579e25`, eight commits ahead of the published `850e5e76` branch. The GitLab branch still needs this accepted range pushed. The candidate uses numeric cgroup filesystem magic `63677270` while retaining mount, identity, ownership, and fail-closed checks. Its reviewed integrity contract matches the exact regression-test hash.
- ATC's owned-resource controls passed 1,478 checks and 31 production reversions. The provenance suite passed 6/6, and full `pnpm verify` passed typecheck, lint, migration lint, 8,000 tests (124 skipped), and every repository guard. The audit-roundtrip test's child timeout is 90 seconds and enclosing timeout 95 seconds; assertions are unchanged.
- Independent acceptance verified commit `078ccfa4c08ec9b5827819512167f0c9a5069efb` / tree `2972daeee99e8a1e240e7d5f35b653d207ef1d29`. The exact-head documentation rebind held because the previous sentence mislabeled `078ccfa4` as the branch tip; this was corrected to distinguish the accepted source parent from local tip `60aea02`. Fresh exact-head rebind is required before push. Then update MR !1, verify current required jobs, run `database_isolation`, and run the manual non-production browser check only if database isolation passes. Merge only into protected `dev` after all required acceptance passes.

## Safety and credentials
- The one-attempt native probe stopped before source reads or container creation because inherited `GIT_PAGER` triggered its fail-closed environment guard. Do not retry it. No native parser compatibility evidence was produced.
- CI test variables are in the private GitLab ATC protected `monitoring/test-drift` environment; variable names and protection/masking/hidden settings were verified without reading values. The user authorized the production RAG URL only for the read-only drift job. Production deployments remain unplayed.
- Do not expose or log any secret values. Keep issue archives outside Git history and do not upload them.

## Remaining migration gaps
- Workflow parity is partial: some original GitHub workflows are intentionally blocked or only partially translated, with reasons and falsifiers recorded in `ci/gitlab/migration-map.json` for each repository.
- Recovered GitHub issue archives remain partial; missing source fields and locally held historical references are documented in the migration handoff. Do not claim a complete issue-history migration.
- Production deploys, schedules, and issue sweeps remain inactive.
