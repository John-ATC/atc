# Production Migration Apply

> **The release pipeline below is the GitLab one and is not ported to GitHub Actions yet (#665, D-411).** Until it is, do not start a release from this runbook as written: a production release is a manual, operator-approved procedure, agreed with the operator step by step.

How pending database migrations reach production, why the path is built the way
it is, and the **only** sanctioned manual fallback. Read this before applying any
migration to prod by hand.

## The standing rule

No prod migration or deploy happens without **per-instance operator approval**.
On the GitLab pipeline that approval is the `deploy_production` job itself: it is
a manual job (`when: manual`) in the `production` environment, so it does not
start until the operator plays it. There is no autonomous prod-apply path, by
design.

## How it works (the automated path)

Migrations are applied to prod by the GitLab `deploy_production` job
(`.gitlab-ci.yml`), which runs `ci/gitlab/deploy-production.sh`, as part of a
`release/x.y.z` pipeline:

1. Cut a release with the `create-release` web pipeline (`ATC_MANUAL_JOB=create-release`,
   `RELEASE_VERSION=x.y.z`). It pushes `release/x.y.z` from `dev` and triggers its pipeline.
2. The triggered release pipeline holds the jobs `deploy_production` lists in its
   `needs`: `guards_build`, `typecheck`, `lint`, `unit_tests`, `secret_scan`,
   `cve_scan`, `contract_tests`, `semgrep_source_analysis`,
   `gitlab_migration_validation`, `database_isolation` and `deploy_staging`.
   `database_isolation` and `deploy_staging` are themselves manual jobs on a
   release pipeline (`when: manual`, `allow_failure: false`), so the operator
   plays three jobs in order: `database_isolation`, `deploy_staging`, then
   `deploy_production`.
3. `deploy_production` waits on **all** of those jobs directly (#1349). If any
   fails, prod is blocked. Staging is **not** optional on this pipeline: the
   job's rules offer it only when `STAGING_PIPELINE_ENABLED` is `"true"` on a
   protected `release/x.y.z` branch, and `ci/gitlab/deploy-production.sh` refuses
   to run without `deploy_staging`'s receipt for the exact release commit
   (`ci-receipts/staging.sha`). The job also checks `database_isolation`'s
   receipt (`ci-receipts/database.sha`) against the release commit first.

   **Where the RLS snapshot diff and the cross-tenant probe run.** The
   pre-2026-10 GitHub deploy had them as jobs of their own (`rls-snapshot-diff`,
   `cross-tenant-probe`). Neither name is in `deploy_production`'s `needs`, but
   both checks still gate production: `database_isolation` runs
   `ci/gitlab/owned-isolation.sh`, which reaches
   `ci/gitlab/database-isolation.sh` and, through it, the check list in
   `ci/gitlab/isolation-checks.mjs`. That list includes `pnpm rls:check`
   (`scripts/rls-snapshot-diff.ts`), `pnpm grants:check`, the RLS and Stripe
   webhook integration tests, and `pnpm test:cross-tenant`, among others.
4. `deploy_production` then **waits for the operator to play it**, as the last of the three manual jobs.
5. Once played, `ci/gitlab/deploy-production.sh` runs, in order:
   - `supabase db push --include-all --db-url "$SUPABASE_PROD_DB_URL"` (from `apps/main`) — applies every
     pending migration **and records each in the `schema_migrations` ledger**.
   - `scripts/check-schema-drift.ts --target=main` — fails the deploy if the
     ledger diverges from what the DB actually reports (catches a silent push
     failure or an out-of-band dashboard change).
   - model-live check → Vercel prod deploy → smoke test → Inngest sync → tag →
     GitLab release. The GitLab `release_merge_back` job (`ci/gitlab/release-merge-back.sh`)
     then checks that `dev` holds the release, and otherwise looks for a merged
     GitLab merge request from `merge-back/x.y.z` into `dev` (#652). That job belongs to
     the unported GitLab release pipeline (#665). Until #665 lands, fixes made on a release
     branch return to `dev` through a GitHub pull request, agreed with the operator; no
     GitHub automation checks it. The GitLab job never looks at GitHub pull requests: it
     exits 0 by one of two paths: the release commit is already an ancestor of GitLab's `dev`, or a
     GitLab merge request from `merge-back/x.y.z` into `dev` has merged (`state=merged`; the job
     trusts the branch name and does not check the merge request's content, #658). A merged
     merge-back PR copied to GitLab's `dev` by the mirror push satisfies the first path only if
     the release commit is in its history, which a squash merge would not give. Failing both, the
     job exits 1.

Because migration-apply happens *inside* the approved prod deploy, schema changes
ship with the code that needs them — one approval, one ledger-correct apply.

### Why deploy_production depends on the CI jobs directly

History, from the pre-2026-10 GitHub workflow: before #1349, `deploy-production` listed only `deploy-staging` in `needs` and
relied on `always() && !failure()` to run when staging was skipped. Because
`failure()` evaluates the whole ancestor chain, a failing CI gate (e.g. the old
pre-migration grants-drift check, #1350) silently blocked prod — which is what
forced the manual psql apply behind the D-285 ledger desync. Depending on the CI
gates directly makes that blocking intentional instead of an emergent property of
a chain built for a feature that's turned off.

## Manual fallback — `supabase db push` ONLY, never raw psql

If you must apply a migration to prod outside a release (incident, hotfix), use
the Supabase CLI so the **ledger is recorded**:

```bash
# DB_URL = prod connection string. Pull it from the deployed Vercel env / the
# GitLab 'production' environment variable SUPABASE_PROD_DB_URL. Do NOT echo it.
cd apps/main
npx supabase db push --include-all --db-url "$DB_URL"

# Then confirm the ledger matches reality:
cd ../..
pnpm tsx scripts/check-schema-drift.ts --target=main --db-url "$DB_URL"
```

`supabase db push` is **idempotent** (already-applied migrations are skipped) and
writes a `schema_migrations` row for each migration it applies.

### NEVER apply prod migrations with raw `psql -f`

`psql -f some_migration.sql` against prod creates the objects but writes **no**
`schema_migrations` ledger row. The migration history then disagrees with the
live schema — exactly the **D-285** incident: Phase 1 pricing objects existed in
prod but were untracked, so the next release's drift gate could neither see them
nor reconcile them (D-288 had to repair the ledger by hand). Raw psql for
migrations is prohibited.

## Out-of-band drift detection

The `prod_drift` job (`ci/gitlab/prod-drift.sh`; history: `prod-drift-check.yml` until 2026-10) is read-only and was designed to run nightly. GitLab runs no pipeline schedule, and the GitHub port in `.github/workflows/scheduled.yaml` (08:00 UTC daily) is switched off: it runs on its timer only when the repository variable `ATC_SCHEDULED_JOBS` lists it, and no read login for the production main database exists (`docs/cicd/github-actions-port.md`), so do not assume it ran last night. It diffs prod grants/RLS against the
committed baselines and fails the run on divergence, recording a per-check status in `ci-receipts/prod-drift-status.tsv`. When switched on, a failure opens a `Scheduled job failing: prod_drift` issue through `report_failure`; the legacy workflow's own issue is gone. It's
decoupled from releases and from `STAGING_PIPELINE_ENABLED`, so, when a schedule runs it, manual changes to
prod surface even when no release is in flight (D-289).

## Related

- `cancel-before-production.md` — reject at the prod approval gate.
- `rollback-database.md` — undo an applied migration.
- `nightly-test-db-migration.md` — how migrations are applied to the test DB.
- D-285 / D-288 / D-289 in `MEMORY.md`; issues #1349, #1350, #533.

See also: `migrations.md` (the PR-time procedure for migrations and snapshots) and `nightly-test-db-migration.md` (the nightly test database, currently blocked).
