# Runbooks

One line per file in this directory, grouped by concern. Entries marked **(dated)** are snapshots or design notes written at a point in time, not procedures to follow; check them against the code before relying on them.

Releases are manual until the release workflow is live (#665, D-411); several release and recovery runbooks carry a banner saying so.

## Working in the repo

- `pr-workflow.md`: how the hash-bound audit-marker gate works.
- `pr-self-review.md`: checklist to run before opening a PR.
- `triage.md`: the manual sweep of open issues, PRs and alerts.
- `claude-code-setup.md`: the shared Claude Code hooks, subagents and per-user settings.
- `anti-patterns.md`: the recurring bug classes (D-091) and what catches each.
- `slop-detection.md`: how low-quality generated code is detected (lint rules, `slop-check`).
- `flaky-test-policy.md`: quarantine and fix-or-delete rules for flaky tests (the stale-skip check is not built yet).
- `help-docs.md`: authoring customer help docs and their screenshots.
- `email-samples.md`: rendering customer-facing email templates for review.
- `route-partitions-settings-groups.md`: where new routes may live under `/settings` and `/groups`.

## CI and tooling

- `ci-runners.md`: self-hosted GitLab runner topology. ATC no longer uses these runners; it runs on GitHub-hosted runners.
- `ci-shift-left-plan.md` **(dated)**: plan to move checks earlier in CI; never executed as written.
- `dependency-ignore-watch.md`: watch on Dependabot-ignored majors; no scheduled trigger yet (#666).
- `supabase-advisor-check.md`: weekly Supabase Security Advisor check.
- `load-testing.md`: running and reading load tests.
- `error-injection-probe-design.md` **(dated)**: design of the error-injection probes; the probes themselves are in `apps/main/test/error-injection/`.
- `audit-followups-2026-05-26.md` **(dated)**: findings from the 2026-05-26 audit and where each landed.
- `audit-gaps.md` **(dated)**: triage of scan-coverage gaps from an external audit.
- `onboarding-funnel-audit.md` **(dated)**: one-time sweep of the onboarding and tenant-lifecycle surface.

## Database and migrations

- `migrations.md`: the procedure for any PR that touches migrations or RLS/grants snapshots.
- `prod-migration-apply.md`: how migrations reach production and the one sanctioned manual fallback.
- `nightly-test-db-migration.md`: recreating the nightly test database; blocked on #666 and #689.
- `rollback-database.md`: recovering from a bad migration.
- `supabase-setup.md`: setting up a Supabase project for a new environment.

## Releases, rollback and recovery

- `rollback-application.md`: promoting a previous Vercel deployment.
- `cancel-before-production.md`: stopping a release before production (describes a gate that does not exist yet).
- `disaster-recovery.md`: restore and hotfix procedures for outages beyond a simple rollback.
- `vercel-env-checklist.md` **(dated)**: Vercel env-var audit from 2026-05-26; verify against `apps/main/src/lib/env.ts`.
- `feature-flags.md`: operational toggles.
- `kill-switches-blast-radius.md`: what each kill switch disables.

## Security, secrets and privacy

- `secret-rotation.md`: secret rotation policy (operator-protected).
- `stripe-price-ids.md`: Stripe price-ID hygiene per environment (operator-protected).
- `encryption-key-management.md`: credential encryption keys and rotation.
- `apify-token-scoping.md`: scoping the Apify API token.
- `oauth-providers-setup.md`: Google, Microsoft and Facebook sign-in.
- `gmail-inbound-setup.md`: connecting tenant Gmail for inbound mail.
- `platform-admin-seeding.md`: creating the first platform admin.
- `crown-jewel-annual-audit.md`: annual check of the reserved parent domain.
- `forensics-manual-access.md`: producing forensic snapshots under legal process.
- `pentest-scoping.md`: scoping and running a penetration test.
- `incident-response.md`: priorities, first response and the trace-line convention.
- `breach-response.md`: notification windows and steps for a data breach.
- `ccpa-staging-cleanup.md`: propagating CCPA deletions to staging by hand.
- `staging-pii-risk-acceptance.md`: why real PII in staging is accepted, and its conditions.
- `upload-virus-scanning-risk-acceptance.md`: why upload virus scanning is deferred.
- `year-end-1099.md`: year-end 1099-NEC procedure.
