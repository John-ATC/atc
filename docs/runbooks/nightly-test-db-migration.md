# Nightly test-DB migration record and recovery runbook

> **Blocked, and the store named below is gone (#666, #689).** The nightly job is not ported to GitHub Actions, and no main test database is reachable today. Where this runbook says to paste values into the GitLab CI/CD variable store, read it as history: secrets now live in GitHub Actions secrets (repository or Environment) for `John-ATC/atc`, and the GitLab variables are not read by anything that runs. The procedure below is kept as written, to be redone against GitHub Actions once #666 and #689 land. Related: `docs/runbooks/migrations.md`, `docs/runbooks/prod-migration-apply.md`.

Keep the nightly DB-backed suites on the dedicated test/staging database and recover that boundary if its project or credentials must be replaced.

**Owner:** operator (platform/infra) — not automatable; every recovery step needs the Supabase dashboard or the store that holds the nightly job's variables (GitLab CI/CD variables, environment `nightly-tests`).
**Status:** COMPLETED by D-257; issue #386 is closed. Retain this as the credential-rotation and disaster-recovery procedure.
**Current state:** per #689 (open), the database that GitLab's `SUPABASE_TEST_DB_URL` names did not accept connections when last checked (2026-12-09), so no main test database is reachable today; `docs/cicd/github-actions-port.md` records the same. Step 1 below is what would restore one.
**Refs:** D-112, D-257, PR #385, issue #386.

---

## Why this exists

History: PR #385 (D-112) wired `SUPABASE_DB_URL` into the pre-2026-10 workflow `.github/workflows/nightly-full-test.yml` (now a frozen record in `ci/legacy-github-workflows/`) so the DB-backed Tier-2 suites (RLS, the service-role proxy suite, and the four cross-tenant Inngest probes) actually run instead of silently `describe.skip`-ing.

D-257 provisioned the dedicated test/staging Supabase project and removed the pre-launch exception that pointed these suites at the prod-serving `atc-main` project. The nightly job must continue resolving the main test-database variables listed in step 2 to the dedicated project.

The nightly invokes **real, destructive global crons** against whatever DB those variables resolve to, on every run:

| Cron | Effect |
|------|--------|
| `billingPeriodRollover` | iterates **every** tenant |
| `abuseRecomputeNightly` | iterates **every** tenant |
| `helpDocVersionsPurge` | **PURGE** |
| `helpSubmissionDailyReset` | **RESET** |
| `bookingCommissionRetentionPurge` | delete |
| `forensicsLogPurgeCron` | delete |
| `userDataPurgeAfterGrace` | delete |

These operations are safe only on the disposable test/staging database. Pointing them at a production-serving project could mutate or delete tenant data.

---

## How the workflow consumed the secrets (history — the pre-2026-10 GitHub workflow)

The nightly suites now belong to the GitLab `nightly_full_test` scheduled job (`.gitlab-ci.yml`, `ci/gitlab/nightly-tests.sh`); they are not ported to GitHub Actions yet (#666), and that job's variable wiring is described in step 2 below. History: `.github/workflows/nightly-full-test.yml` read the dedicated test-project secret names. Their values must remain bound to the test/staging project. Recreating the project requires rotating secret *values*, not rewiring YAML.

```yaml
# history: .github/workflows/nightly-full-test.yml (job env), pre-2026-10
NEXT_PUBLIC_SUPABASE_URL:      ${{ secrets.SUPABASE_TEST_URL }}
NEXT_PUBLIC_SUPABASE_ANON_KEY: ${{ secrets.SUPABASE_TEST_ANON_KEY }}
SUPABASE_SERVICE_ROLE_KEY:     ${{ secrets.SUPABASE_TEST_SERVICE_KEY }}
SUPABASE_DB_URL:               ${{ secrets.SUPABASE_TEST_DB_URL }}
```

History: the seed step ran `pnpm tsx scripts/seed-tier2-test.ts` against whatever those secrets resolved to. Today `ci/gitlab/nightly-tests.sh` runs it (stage `main_seed`) after main preparation, against `SUPABASE_TEST_DB_URL`, which the script exports as `SUPABASE_DB_URL`.

---

## Recovery procedure

Use this procedure only when recreating the dedicated project or rotating its credentials. The initial migration is already complete.

### 1. Stand up a dedicated test Supabase project

- Region **us-east-1** (matches the existing project; whether it is also close to the runner that connects has not been checked).
- Apply the full schema from `apps/main/supabase/migrations/` using the same reset/apply path as the shared test database. The schema must match production so RLS and the proxy suite exercise the real policies.
- Do **not** load any customer or production data. This project exists solely to be repeatedly mutated and purged by the nightly.

### 2. Repoint the nightly job's variables

The nightly job (`nightly_full_test` in `.gitlab-ci.yml`) reads these as GitLab CI/CD variables scoped to the `nightly-tests` environment (`ci/gitlab/README.txt`, "VARIABLE ENVIRONMENT SCOPES"). Update the **values** of:

| Variable | New value |
|----------|-----------|
| `NEXT_PUBLIC_SUPABASE_URL` | new project URL (`https://<new-ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | new project anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | new project service-role key |
| `SUPABASE_TEST_DB_URL` | new project DB URL — **see the pooler caveat below** |

`SUPABASE_RAG_TEST_DB_URL` and `ANTHROPIC_API_KEY_TEST` are read by the same job but are not part of this procedure: it replaces the main test project only. (On GitLab `SUPABASE_RAG_TEST_DB_URL` names the shared, live RAG database, #685; see `docs/cicd/github-actions-port.md`.)

The four names above are the ones `ci/gitlab/nightly-tests.sh` reads, directly (`SUPABASE_TEST_DB_URL`) or through the preflight `scripts/check-critical-rag-db.ts` it runs (the other three). The names and the `nightly-tests` scope come from the scripts, `.gitlab-ci.yml` and `ci/gitlab/README.txt`; whether the GitLab project actually holds them there has not been checked (that needs the GitLab project settings). The legacy GitHub Actions repo secrets `SUPABASE_TEST_URL`, `SUPABASE_TEST_ANON_KEY`, `SUPABASE_TEST_SERVICE_KEY` and `SUPABASE_TEST_DB_URL` were read only by the frozen legacy workflows (`ci/legacy-github-workflows/nightly-full-test.yml` and `deploy.yml`) and no longer affect the nightly (the GitLab variable `SUPABASE_TEST_DB_URL` above is a different store). `SUPABASE_TEST_URL` and `SUPABASE_TEST_ANON_KEY` are still read by the GitLab staging deploy (`ci/gitlab/deploy-staging.sh`), a different job and environment.

A remote database is reset only if `ATC_SHARED_RAG_PROJECT_REF` is set and the URL shows it is a different project (`ci/gitlab/reset-target-guard.mjs`, #685); `.gitlab-ci.yml` does not set it, so it would have to be a GitLab variable (whether one exists has not been checked). Without it the job's preparation stage refuses the new project's URL.

> **Pooler caveat (this is the one that bites):** `SUPABASE_TEST_DB_URL` should be the **session-mode pooler** URL on **port 5432**, because the IPv6 direct-connection string Supabase shows by default needs IPv6 from wherever the job runs. The job runs on the owned GitLab runner (tags `atc`, `owned` in `.gitlab-ci.yml`); **unverified:** whether that runner has IPv6 or is IPv4-only (the earlier "IPv4-only" claim was about GitHub Actions runners and was not re-checked for any runner). Use the connection string labelled *Session mode* / *Shared Pooler* in the dashboard (`...pooler.supabase.com:5432`), not the *Direct connection* string. If the runner cannot reach a direct-connection URL, the nightly fails with a connection timeout, not an auth error — so it can look like a credentials problem when it is actually a reachability problem.

Treat all four values as secrets: paste them straight into the GitLab variable store, never echo them into a terminal, a commit, or this file.

### 3. Confirm the seed script targets the new project

`scripts/seed-tier2-test.ts` seeds the two-tenant fixture the RLS and cross-tenant suites depend on. It reads `SUPABASE_DB_URL`, which `ci/gitlab/nightly-tests.sh` sets from `SUPABASE_TEST_DB_URL`, so once step 2 is done it will target the new project automatically. No code change expected — just confirm the script still runs clean against the new schema (a missing table or column will surface here first).

### 4. Dispatch the nightly once and confirm green

- Trigger the nightly once. History: this step was written for `nightly-full-test.yml` via **workflow_dispatch** (Actions tab → the nightly workflow → *Run workflow*), which no longer exists as a live workflow. Today the suites belong to the GitLab `nightly_full_test` job, whose only rule is a pipeline schedule with `ATC_SCHEDULE_KIND=nightly`. Per CLAUDE.md the scheduled jobs run nowhere automatically until #666 ports them, and there is no manual trigger for this job, so this step cannot be carried out as written today. Until #666 ports or replaces the job (the GitHub `scheduled.yaml` does not run it), the recovery cannot be confirmed by a nightly run.
- Confirm the run is green end-to-end, specifically that the previously-skipped DB-backed suites (RLS, proxy, the four cross-tenant Inngest probes) now **execute** rather than skip.
- If `SUPABASE_TEST_DB_URL` was set to a direct-connection string, this is where it fails — re-check the pooler caveat in step 2.

## Verification checklist

- [ ] New test project exists in us-east-1 with the prod-matching schema applied.
- [ ] The four variables in step 2 resolve to the new project.
- [ ] `SUPABASE_TEST_DB_URL` is the session-mode pooler URL on port 5432 (not the IPv6 direct connection; reachability from the runner is unverified, see the caveat).
- [ ] Not checkable today: a green nightly run with the DB-backed suites executing (not skipped), as in step 4. Until #666 ports or replaces the job, confirm the new project another way, for example by running the seed and a DB-backed suite against it by hand.

## Rollback

If the test project misbehaves, leave the nightly red while repairing or recreating that project. Do not repoint destructive suites to `atc-main` or another production-serving database.

See also: `migrations.md` (the PR-time procedure for migrations and snapshots) and `prod-migration-apply.md` (how migrations reach production).
