ATC GITLAB CI MIGRATION

SOURCE AND SCOPE

This pipeline was translated from the 17 GitHub workflows (31 source jobs) at
commit c7b4b2e7f6bc20c65851ecbb279867400722b84d. The default branch remains dev.
migration-map.json is the machine-readable, one-row-per-workflow accounting.
Run ci/gitlab/verify.rb after every pipeline edit.

The pipeline is intentionally split by cost and blast radius:

- Merge requests, dev, and release branches automatically run the quality,
  unit, secret, CVE, contract, dependency, and audit-marker gates.
- Database isolation and local Playwright are blocking manual jobs on merge
  requests and releases. A named nightly schedule runs database isolation and
  the complete serialized suites automatically.
- Staging refresh/deploy is manual and exists only on release/x.y.z when
  STAGING_PIPELINE_ENABLED=true.
- Production is a manual, non-interruptible job in the production environment.
  It requires exact-SHA database and staging receipts and directly depends on
  every core gate. Protect the production environment with required approvers.
- CodeQL and the five Dependabot/GitHub-issue control paths have failing adapter
  jobs. They cannot be mistaken for successful replacements.

OWNED RUNNER CONTRACT

Every job is tagged atc, owned, linux, and shell. Register an owned Linux shell
runner that provides Node 24, Corepack, Git, curl, Ruby, Docker, gitleaks, jq,
sha256sum, PostgreSQL client 17, and the libraries required by Playwright.
The runner must permit full, non-shallow clones; GIT_DEPTH=0 is enforced.

The E2E job starts its own pgvector container. ATC_PGVECTOR_IMAGE must be an
immutable image reference containing @sha256:. POSTGREST_SHA256 must be the
reviewed SHA-256 for the pinned PostgREST v14.12 Linux archive. Missing or
mutable values fail before tests run.

DESTINATION SETTINGS REQUIRED BEFORE CUTOVER

The recovery packet did not contain current hosted settings. Configure and
verify all of these in GitLab rather than inferring them from old GitHub state:

1. Set dev as the default branch. Protect dev, release/*, and v* tags; disable
   force-push and deletion; require code-owner approval as appropriate.
2. Enable "Pipelines must succeed" and do not treat skipped pipelines as
   successful. Required merge-request jobs are guards_build, typecheck, lint,
   unit_tests, secret_scan, cve_scan, contract_tests, and audit_marker_gate.
3. Protect the staging and production environments. Production requires an
   explicit human approver and must expose protected variables only to
   protected release branches.
4. Configure merge request pipelines. The audit gate requires full Git history
   and GitLab's CI_MERGE_REQUEST_DIFF_BASE_SHA.
5. Configure schedules with ATC_SCHEDULE_KIND set to one of nightly, contracts,
   prod-drift, or supabase-advisor. Do not enable a schedule until its variables,
   runner capacity, artifact retention, and failure-notification routing have
   been tested against disposable resources.
6. Review artifact retention. This file requests 7-14 days for test and drift
   evidence; no prior hosted retention policy was recovered.
7. Ensure the release token can create branches, releases, merge requests, and
   auto-merge requests but cannot bypass protected environment approvals.

CI VARIABLES: NAMES AND SCOPES ONLY

Never copy a value from a name or this file. Recover or rotate each value in the
authorized secret manager. Mark credentials masked and protected wherever the
GitLab variable format permits it.

Repository or runner configuration:

- ATC_SUPABASE_CLI_VERSION (exact x.y.z)
- ATC_VERCEL_CLI_VERSION (exact x.y.z)
- ATC_GITLEAKS_VERSION (exact x.y.z installed on the owned runner)
- ATC_PGVECTOR_IMAGE (image@sha256:digest)
- POSTGREST_SHA256
- STAGING_PIPELINE_ENABLED
- RAG_BETA_URL, RAG_BETA_HEALTH_URL
- STAGING_URL, STAGING_HEALTH_URL
- PRODUCTION_URL, PRODUCTION_HEALTH_URL, RAG_PRODUCTION_HEALTH_URL
- INNGEST_SERVE_URL

Protected/masked credentials and hosted identifiers:

- GITLAB_AUDIT_TOKEN (read API for MR metadata and notes)
- GITLAB_RELEASE_TOKEN (API scope for protected release automation)
- ANTHROPIC_API_KEY, ANTHROPIC_API_KEY_TEST
- APP_STAGING_URL, APP_BASE_URL
- DB_URL, PROD_DB_URL, STAGING_DB_URL
- INNGEST_API_KEY
- STRIPE_TEST_SECRET_KEY, STRIPE_WEBHOOK_SECRET
- SUPABASE_ACCESS_TOKEN
- SUPABASE_PROD_DB_URL, SUPABASE_RAG_PROD_DB_URL
- SUPABASE_TEST_DB_URL, SUPABASE_RAG_TEST_DB_URL
- SUPABASE_TEST_URL, SUPABASE_TEST_ANON_KEY, SUPABASE_TEST_SERVICE_KEY
- NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY
- SUPABASE_SERVICE_ROLE_KEY (maps to the test service key for isolation jobs)
- TEST_E2E_OWNER_EMAIL, TEST_E2E_OWNER_PASSWORD
- TEST_OVERRIDE_EMAIL, TEST_OVERRIDE_PHONE
- VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID,
  VERCEL_RAG_PROJECT_ID

The source inventory also recorded GH_PAT and GITHUB_TOKEN. They are not copied
to GitLab. GITLAB_AUDIT_TOKEN and GITLAB_RELEASE_TOKEN are narrowly scoped
destination replacements. No live database, domain, project, or credential
value is present in this migration.

MANUAL WEB PIPELINE SELECTORS

Set ATC_MANUAL_JOB to exactly one of:

- create-release, with RELEASE_VERSION=x.y.z
- inngest-sync
- contracts
- prod-drift
- supabase-advisor
- codeql-adapter
- dependency-automation-adapter
- dependency-ignore-adapter

The last three always fail with the preserved reason and falsifier. They are
operator-visible migration gaps, not green placeholders.

WORKFLOW ACCOUNTING

- ci.yml -> guards_build
- codeql.yml -> codeql_adapter_blocked
- contracts-canary.yml -> contract_canary
- dependabot-automerge.yml -> dependency_automation_blocked
- dependabot-regression-detector.yml -> dependency_automation_blocked
- dependabot-retry-ci.yml -> dependency_automation_blocked
- dependabot-update-branch.yml -> dependency_automation_blocked
- dependency-ignore-watch.yml -> dependency_ignore_signal_blocked
- dependency-review.yml -> dependency_review
- deploy.yml -> automatic gates, database_isolation, deploy_rag_beta,
  deploy_staging, and deploy_production
- e2e.yml -> e2e_local
- inngest-sync.yml -> inngest_sync
- nightly-full-test.yml -> nightly_full_test
- pr-audit-section-check.yml -> audit_marker_gate
- prod-drift-check.yml -> prod_drift
- release.yml -> create_release_branch
- supabase-advisor-check.yml -> supabase_advisor

VERIFICATION AND FIRST RUN

1. Run ruby ci/gitlab/verify.rb. It validates YAML, the 17/31 accounting,
   executable helpers, owned runner tags, manual production, direct gate edges,
   exact-SHA staging/database receipts, and fail-closed adapter jobs.
2. Run the negative control documented in the handoff: change production's
   when: manual to when: on_success in a temporary copy. The verifier must fail.
3. Lint .gitlab-ci.yml with the destination GitLab CI Lint API before enabling
   any pipeline. Local YAML validation cannot prove instance-specific includes,
   licensed features, protected-environment rules, or runner availability.
4. Run a merge-request pipeline with no secrets, then a manual database and E2E
   validation against disposable test resources.
5. Run a release branch through staging with disposable projects. Inspect the
   exact-SHA health response and staging artifact before protecting the job.
6. Configure and test production approval with a non-production environment
   clone. Do not point the first destination run at a live database.

The Vercel path keeps the two-app deployment and exact hosted revision checks.
Vercel CLI authentication still requires VERCEL_TOKEN; runtime OIDC does not
replace it. Supabase migrations remain CLI-ledgered, and product request,
database, and Inngest execution stay on their existing services rather than on
CI runners.
