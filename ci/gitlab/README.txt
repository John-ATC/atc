ATC GITLAB CI MIGRATION

SOURCE AND SCOPE

This pipeline was translated from the 17 GitHub workflows (31 source jobs) at
commit c7b4b2e7f6bc20c65851ecbb279867400722b84d. The default branch remains dev.
migration-map.json is the machine-readable, one-row-per-workflow accounting.
Run ci/gitlab/verify.rb after every pipeline edit.

The pipeline is intentionally split by cost and blast radius:

- Merge requests, dev, and release branches automatically run the quality,
  unit, secret, CVE, contract, dependency, and audit-marker gates.
- Protected default-branch pushes (and, on GitHub, a nightly timer and a manual
  run of the same script) independently run TEST database RLS and grants
  drift checks, keeping both outcomes in ci-receipts/test-drift.json. This job
  shares the test database lock and performs no reset or migration. Missing
  either TEST target fails the job. Drift fails the pipeline and retains the
  result artifact; GitHub tracking-issue creation is not claimed equivalent.
- Database isolation and local Playwright are blocking manual jobs on merge
  requests and releases. A named nightly schedule runs database isolation and
  the complete serialized suites automatically.
- Staging refresh/deploy is manual and exists only on release/x.y.z when
  STAGING_PIPELINE_ENABLED=true.
- Production is a manual, non-interruptible job in the production environment.
  It requires exact-SHA database and staging receipts and directly depends on
  every core gate. Protect the production environment with required approvers.
- Semgrep performs automatic fail-closed source analysis. Project-scoped
  Renovate creates dependency MRs; GitHub-specific regression labeling,
  failed-job retry, and dependency-ignore issue signaling remain disclosed gaps.

OWNED RUNNER CONTRACT

Default jobs are tagged atc, owned, and linux and retain a 3-CPU/3-GiB
unprivileged allocation. Only guards_build uses atc, owned-build-4g, and linux,
requiring a separate 3-CPU/4-GiB profile. That profile must not carry the generic
owned tag, which would let it accept the other jobs. Keep global concurrency 1
across both profiles on the owned 4-CPU/6-GiB Linux VM.
A third profile, owned-light, is a separate gitlab-runner process on its own
2-CPU/3-GiB VM at concurrency 2, with 1200-MiB/1-CPU containers. It carries the
owned-light tag alone so it cannot accept default or build jobs, and the
concurrency-1 rule above still governs the two heavy profiles, which share one
process and must stay serial. A 1200-MiB container cannot complete pnpm install:
cve_scan and contract_tests were trialled here and both were OOM-killed (exit
137) mid-install, so any job inheriting the default before_script belongs on a
heavy profile. Skipping bootstrap.sh is necessary but not sufficient to qualify:
gitlab_migration_validation also overrides before_script, yet its Ruby and
Postgres tooling needs far more than 1200 MiB. The profile currently serves
audit_marker_gate and secret_scan.
The job image is a pinned multi-architecture Node 24 Bookworm digest.
Typecheck and build run through ci/gitlab/run-workspace.sh with one workspace
at a time and a command-scoped 2048-MiB Node old-space ceiling. Both retain the
complete recursive selection and propagate failures; build retains the original
engine, integrated TypeScript validation, and static generation for both apps.
With repaired Next 16.3.8, an isolated 4-GiB build completed with zero OOM kills;
the same original-engine command failed at 3 GiB. Peak usage reached the 4-GiB
ceiling while reclaiming file cache, so headroom is limited. This is the smallest
tested passing cap, not an exact minimum or a repeatability guarantee. Validate
the registered profile before activation. Local staging/Vercel builds require
separate capacity verification.
ci/gitlab/install-tools.sh installs the exact reviewed packages and checksum-
verified binaries needed by each job, then executes them to validate availability.
This includes Ruby, Docker CLI 28.5.1, gitleaks 8.24.3, jq, PostgreSQL client
17.11, Python venv, and QEMU. The runner host's tools are not job prerequisites.
The GitLab secret scanner explicitly extends gitleaks' default rules. Its
production fixture scans real clean/planted Git history before scanning the
repository. The legacy root config contains only an allowlist, so it cannot
serve as the active GitLab ruleset. The two public local-test encryption keys
are exact-value exceptions; arbitrary secrets in .gitlab-ci.yml remain scanned.
PostgreSQL packages use the official signed PGDG repository and a pinned key
checksum. Unavailable pins fail the job; update them through a reviewed change.
Playwright installs its lockfile-selected Chromium and Linux dependencies in
both E2E and staging before browser tests.
The runner must permit full, non-shallow clones; GIT_DEPTH=0 is enforced.
The effective before_script sources comparison-base.sh before bootstrap. It
fetches the actual MR target in the target project (the default branch for other
events), requires a common ancestor, and exports one immutable SHA to all four comparison guards.
Missing or mismatched GitLab bindings and failed fetches/comparisons fail closed.
Historical GitHub/local invocation retains its origin/dev fallback.

Only e2e_local and database_isolation receive a privileged service: the official
docker:28.5.1-dind-rootless image, capped by runner configuration at 1 CPU and
2 GiB for the single measured bootstrap-capacity trial. Do not mount the host
Docker socket. The owned runner and service must
support amd64 execution on ARM64 through the installed QEMU interpreter;
Rosetta is not a prerequisite. prepare-postgrest.sh verifies and executes the
actual PostgREST archive. Its ARM wrapper bounds GHC's address-space reservation
and heap so QEMU does not exhaust the 3-GB build allocation at startup.

The E2E job starts its own pgvector container. ATC_PGVECTOR_IMAGE must be an
immutable image reference containing @sha256:. POSTGREST_SHA256 must be the
reviewed SHA-256 for the pinned PostgREST v14.12 Linux archive. Missing or
mutable values fail before tests run.

The mandatory database_isolation job uses owned-isolation.sh to launch real
Supabase-managed PostgreSQL, GoTrue and PostgREST with pinned native ARM64
manifests. Main and RAG have separate databases cloned from the pristine managed
template before application migrations. No local auth stub or supplemental
application grants are applied. Both real apps and forwarding gateways run in
the 3-GiB job. The rootless DinD service has a direct 2-GiB, 1-CPU
cgroup within a dedicated ancestor enforcing at most 512 tasks. Both the
ancestor and the actual service descendant must have zero PID denial events. The PostgreSQL (768 MiB), GoTrue (128 MiB), two PostgREST (128 MiB
each), and Redis (64 MiB) launch flags remain requested child limits; this
daemon's driver-none mode does not enforce them individually. Both isolation
and E2E must observe their actual job and shared service parent bounds,
identities, and baseline/final resource events. Unknown, excessive, changed
or unavailable bounds, OOM events, PID denials or unexpected exits prevent
acceptance. Actual swap limits and usage are disclosed separately.
The complete existing reset/migration/RLS/grants/Stripe/RAG/ledger/cross-tenant
sequence remains mandatory. A live approved trial must establish compatibility
and capacity; source fixtures alone cannot activate or accept this environment.

Only explicit test-scoped external provider inputs reach app children. Database
URLs, local Supabase JWTs, application encryption and inter-service keys are
fresh per job. Dotenv files and auth bypass variables are rejected. A private
launch receipt records the actual clean Git checkout; the health route rereads
every tracked blob from file descriptors, checks it against Git object identity,
and signs a fresh challenge. Git's assume-unchanged/stat cache cannot conceal
changed source bytes. The live probe independently compares
CI_COMMIT_SHA and the launch tree/job. Vercel shared-host observations retain
their existing semantics. Cleanup removes only this run's labeled resources;
failed checks or cleanup remove the database acceptance receipt. Runtime secret
files and logs stay private and are deleted, never included in artifacts.
Before cleanup, always-retained diagnostics capture fixed stage names, elapsed
time, exit/signal outcomes and allowlisted owned container/process state. The
seven mandatory isolation families retain actual nonzero examined counts;
skipped, zero-test or missing observations cannot pass. Preparation outcomes
and actual resource evidence are also retained, without raw logs, commands,
environment, SQL or credentials. Diagnostic publication failure blocks
acceptance while cleanup still runs. E2E retains exited containers until its
owned cleanup captures state, and reports cleanup failures as job failures.

DESTINATION SETTINGS REQUIRED BEFORE CUTOVER

The recovery packet did not contain current hosted settings. Configure and
verify all of these in GitLab rather than inferring them from old GitHub state:

1. Set dev as the default branch. Protect dev, release/*, and v* tags; disable
   force-push and deletion; require code-owner approval as appropriate.
2. Enable "Pipelines must succeed" and do not treat skipped pipelines as
   successful. Required merge-request jobs are guards_build, typecheck, lint,
   unit_tests, secret_scan, cve_scan, contract_tests, semgrep_source_analysis,
   gitlab_migration_validation, and audit_marker_gate.
3. Protect the staging and production environments. Production requires an
   explicit human approver and must expose protected variables only to
   protected release branches.
4. Configure merge request pipelines. The audit gate requires full Git history
   and GitLab's CI_MERGE_REQUEST_DIFF_BASE_SHA.
5. Configure schedules with ATC_SCHEDULE_KIND set to one of nightly, contracts,
   dependencies, prod-drift, or supabase-advisor. Do not enable a schedule until its variables,
   runner capacity, artifact retention, and failure-notification routing have
   been tested against disposable resources.
6. Review artifact retention. This file requests 7-14 days for test and drift
   evidence; no prior hosted retention policy was recovered.
7. Release automation stores no token: it uses CI_JOB_TOKEN (#652). Enable job-token
   Git push (see create-release below) and keep release/* and v* protected.

CI VARIABLES: NAMES AND SCOPES ONLY

Never copy a value from a name or this file. Recover or rotate each value in the
authorized secret manager. Mark credentials masked and protected wherever the
GitLab variable format permits it.

Repository or runner configuration:

- ATC_SUPABASE_CLI_VERSION (exact x.y.z)
- ATC_VERCEL_CLI_VERSION (audited pipeline pin: 63.1.2)
- ATC_SEMGREP_VERSION (audited pipeline pin: 1.180.0)
- ATC_RENOVATE_VERSION (audited pipeline pin: 44.149.3)
- ATC_GITLEAKS_VERSION (audited pipeline and installer pin: 8.24.3)
- ATC_PGVECTOR_IMAGE (image@sha256:digest)
- POSTGREST_SHA256 (audited v14.12 archive checksum in .gitlab-ci.yml)
- STAGING_PIPELINE_ENABLED
- RAG_BETA_URL, RAG_BETA_HEALTH_URL
- STAGING_URL, STAGING_HEALTH_URL
- PRODUCTION_URL, PRODUCTION_HEALTH_URL, RAG_PRODUCTION_HEALTH_URL
- INNGEST_SERVE_URL

Protected/masked credentials and hosted identifiers:

- RENOVATE_TOKEN (project-scoped bot token: repository/MR write only; no environment access)
- ANTHROPIC_API_KEY, ANTHROPIC_API_KEY_TEST
- APP_BASE_URL
- PROD_DB_URL, STAGING_DB_URL
- INNGEST_API_KEY
- STRIPE_TEST_SECRET_KEY, STRIPE_WEBHOOK_SECRET
- SUPABASE_ACCESS_TOKEN
- SUPABASE_PROD_DB_URL, SUPABASE_RAG_PROD_DB_URL
- SUPABASE_TEST_DB_URL, SUPABASE_RAG_TEST_DB_URL
- SUPABASE_TEST_URL, SUPABASE_TEST_ANON_KEY
- NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY
- SUPABASE_SERVICE_ROLE_KEY (maps to the test service key for isolation jobs)
- TEST_E2E_OWNER_EMAIL, TEST_E2E_OWNER_PASSWORD
- VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID,
  VERCEL_RAG_PROJECT_ID

VARIABLE ENVIRONMENT SCOPES

Configure each value only at the listed GitLab environment scope. Duplicate a
test public URL or anon key only where two test scopes need it. Never make a DB
URL a wildcard variable.
Scheduled and web-selected CI workflows run only from the protected default
branch. Secret-bearing isolation and E2E gates run manually only on protected
default/release push pipelines, never on merge-request source code.

- isolation-tests: STRIPE_TEST_SECRET_KEY, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  STRIPE_WEBHOOK_SECRET, STRIPE_CONNECT_WEBHOOK_SECRET, INNGEST_SIGNING_KEY,
  INNGEST_EVENT_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GITHUB_APP_ID,
  GITHUB_APP_PRIVATE_KEY, GITHUB_APP_INSTALLATION_ID, GITHUB_REPO_OWNER,
  GITHUB_REPO_NAME. MICROSOFT_GRAPH_CLIENT_ID and MICROSOFT_GRAPH_CLIENT_SECRET
  are required under the unchanged default-enabled Microsoft OAuth mode. An
  explicitly recovered OAUTH_MICROSOFT_ENABLED=false may be transferred as its
  own scoped configuration; this launcher never supplies a false default.
  The database gates use genuine GoTrue password login and assess tenant
  isolation, not Microsoft OAuth provider integration. OAuth remains untested
  when that existing feature configuration disables it.
  database_isolation is manual only on protected default/release push pipelines,
  and on release pipelines that create_release_branch triggers, after merge. Merge-request source code never receives these credentials.
  All must identify authorized test accounts/resources. Stripe must use test
  mode. The owned job generates its local DB/auth/app bindings; no recovered
  DB URL or service-role token is used for this path. Presence and key shape do
  not prove external credential validity or test-account ownership.
  Prefer ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64 for a protected/masked/hidden
  single-line encoding of the genuine existing GitHub App PEM. Canonical base64
  must roundtrip exactly; the decoded bounded PEM is materialized privately in
  owned tmpfs, read into the child environment, then removed. Direct PEM input
  also supports its existing escaped-newline representation. Never invent a key.
  The GitHub App PEM may instead use ATC_OWNED_GITHUB_APP_PRIVATE_KEY_FILE as
  a protected file variable. It must point to an owner-only 0600 regular file;
  direct, file and base64 inputs are mutually exclusive. Multiline PEM values cannot
  be assumed to meet GitLab masking restrictions. Transfer decoded dotenv
  values individually; never source an entire recovered environment file.
- local-e2e: protected/masked/hidden ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64 only.
  Canonical base64 must decode to one genuine bounded PEM before services start.
  Direct, file and isolation-job aliases are rejected. Keep this credential at
  this exact environment scope; no isolation-only or live-onboarding inputs
  belong here. e2e_local is manual only on protected default/release push
  pipelines, and on triggered release pipelines, after merge, never on merge-request source code. Existing local E2E
  fixtures and app boot checks remain unchanged.
- nightly-tests: SUPABASE_TEST_DB_URL, SUPABASE_RAG_TEST_DB_URL,
  NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY, ANTHROPIC_API_KEY_TEST. These are distinct scoped
  entries even when reviewed values match another environment. Nightly uses
  local Stripe HMAC fixtures and requires no hosted APP_BASE_URL.
- staging: PROD_DB_URL (read-only dump source), STAGING_DB_URL,
  TEST_E2E_OWNER_EMAIL, TEST_E2E_OWNER_PASSWORD, ANTHROPIC_API_KEY_TEST,
  SUPABASE_TEST_URL, SUPABASE_TEST_ANON_KEY, VERCEL_TOKEN, VERCEL_ORG_ID,
  VERCEL_PROJECT_ID, STAGING_HEALTH_URL.
- production: SUPABASE_PROD_DB_URL, VERCEL_TOKEN, VERCEL_ORG_ID,
  VERCEL_PROJECT_ID, VERCEL_RAG_PROJECT_ID, PRODUCTION_HEALTH_URL,
  RAG_PRODUCTION_HEALTH_URL, ANTHROPIC_API_KEY, INNGEST_API_KEY,
  INNGEST_SERVE_URL.
- beta/atc-rag: VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_RAG_PROJECT_ID,
  RAG_BETA_HEALTH_URL.
- monitoring/test-drift: SUPABASE_TEST_DB_URL, SUPABASE_RAG_TEST_DB_URL
  (protected, masked, read-only TEST monitoring roles; no production credentials).
- monitoring/prod-drift: SUPABASE_PROD_DB_URL,
  SUPABASE_RAG_PROD_DB_URL (read-only monitoring roles).
- monitoring/supabase-advisor: SUPABASE_ACCESS_TOKEN.
- monitoring/contracts: STRIPE_TEST_SECRET_KEY, ANTHROPIC_API_KEY_TEST.
- dependency-maintenance: RENOVATE_TOKEN.
- release-automation: none; it pushes and triggers with CI_JOB_TOKEN.

GitLab predefined CI_* values need no stored variable. Non-secret exact tool
pins and destination URLs may remain repository-level only when their values
are safe to disclose. The test scopes must never contain PROD_DB_URL,
SUPABASE_PROD_DB_URL, or SUPABASE_RAG_PROD_DB_URL.

The source inventory also recorded GH_PAT and GITHUB_TOKEN. They are not copied
to GitLab. The audit gate uses GitLab's ephemeral same-project CI_JOB_TOKEN for read-only
MR and notes access (https://docs.gitlab.com/ci/jobs/ci_job_token/). Audit agents
post through the operator's existing authenticated glab session, never through
a job token: scripts/post-audit-comment.sh --gitlab HTTPS_MR_URL PREFIX REPORT.
The publisher explicitly sends Content-Type: application/json for its JSON
request body; the roundtrip fixture rejects a missing header without creating a note.
The exact head and shared raw Git diff hash must match; all notes are paginated.
A current marker is not a pass: each marker carries must-fix:N, derived by the publisher
from the report's Status line and its 🚨 findings (a mismatch is refused), and the gate fails
until every must-fix finding of every current marker is dismissed via --dismiss (#631). Any edited
audit or dismissal note on the MR fails the gate; a doc-only MR still fails on a d091 blocker; a dismissal reason is "pre-existing: ... #N" or
"false positive: ...".
The same job runs check-protected-paths.sh (#632): a change to a path in .gitlab/CODEOWNERS
fails until a branch commit carries "Operator-Approved-Path: <path> <blob sha|deleted>", binding the
approved content. The base revision's checker runs (it guards against mistakes, not against a
branch rewriting .gitlab-ci.yml or verify-audit-markers.sh). Each list's entries must be exact files existing
at its own revision; a shadowing root or docs/ list fails.
A changed head invalidates both audits even if the diff is unchanged.
RENOVATE_TOKEN remains a separate narrowly scoped credential. The historical GitHub producer is used only for GitHub PRs.

No live database or credential value is present in this file.

MANUAL WEB PIPELINE SELECTORS

Set ATC_MANUAL_JOB to exactly one of:

- create-release, with RELEASE_VERSION=x.y.z. The Free plan issues no project access
  token (#652), so the job pushes release/x.y.z with CI_JOB_TOKEN. That needs Settings >
  CI/CD > Job token permissions > "Allow Git push requests to the repository", which lets
  any job in this project push as the user who started its pipeline. A job-token push
  starts no pipeline, so the job triggers the release pipeline (source "pipeline"). The
  rules and the integration gates admit that source only on a protected release branch.
  If the trigger fails after the push, re-run the job: a branch already at the same commit
  is resumed, never moved, and gets another release pipeline (its deploys stay manual). deploy_production creates the GitLab release with the same
  token. The token cannot open an MR, so release_merge_back then checks that dev holds the
  release, or that an MR from merge-back/x.y.z into dev has merged. It checks the branch
  name, not the MR's content, so review that MR as usual (#658). Cut that branch from tag
  vX.Y.Z, never rebase the protected release branch, and retry the job once it merges;
  retrying it redeploys nothing.
- inngest-sync
- contracts
- prod-drift
- supabase-advisor
- dependency-updates
- dependency-controls-gap
- dependency-ignore-adapter

dependency-updates runs the real project-scoped Renovate producer.
dependency-controls-gap and dependency-ignore-adapter fail with their preserved
reasons and falsifiers; they cannot be mistaken for completed parity.

WORKFLOW ACCOUNTING

The source workflows live in ci/legacy-github-workflows/, moved out of
.github/workflows/ (#674) so GitHub can never register or run them.

- ci.yml -> guards_build
- codeql.yml -> semgrep_source_analysis (source analysis replacement; no CodeQL upload claim)
- contracts-canary.yml -> contract_canary
- .github/dependabot.yml -> renovate.json + dependency_updates
- dependabot-automerge.yml -> dependency_updates + dependency_controls_gap
- dependabot-regression-detector.yml -> dependency_updates + dependency_controls_gap
- dependabot-retry-ci.yml -> dependency_updates + dependency_controls_gap
- dependabot-update-branch.yml -> dependency_updates + dependency_controls_gap
- dependency-ignore-watch.yml -> dependency_ignore_signal_blocked
- dependency-review.yml -> dependency_review
- deploy.yml -> automatic gates, database_isolation, deploy_rag_beta,
  test_database_drift, deploy_staging, and deploy_production
- e2e.yml -> e2e_local
- inngest-sync.yml -> inngest_sync
- nightly-full-test.yml -> nightly_full_test
- pr-audit-section-check.yml -> audit_marker_gate
- prod-drift-check.yml -> prod_drift
- release.yml -> create_release_branch
- supabase-advisor-check.yml -> supabase_advisor

VERIFICATION AND FIRST RUN

1. Run ruby ci/gitlab/verify-falsifiers.rb, ci/gitlab/test-pg-restore-filter.sh,
   ci/gitlab/test-docker-api-ready.sh, node ci/gitlab/test-audit-roundtrip.mjs,
   node ci/gitlab/test-comparison-base.mjs --consumers, and
   node ci/gitlab/test-test-drift.mjs.
   CI runs these consumers. The verifier compares the complete pipeline against
   pipeline-contract.json before crossing every reviewed input partition. New
   variables, literals, inherited settings, commands, environments, cache paths,
   stages, and needs fail closed. The falsifiers mutate every executable job and
   shell helper. Audit roundtrip fixtures use 8,000 real Git paths and valid
   markers beyond the first notes page. Restore fixtures reject fatal statuses
   even when a tolerated diagnostic appears first.
   Contract updates require review of every changed row, then explicit
   ruby ci/gitlab/refresh-contract.rb --accept-reviewed-contract and independent
   acceptance of the resulting exact head. Never refresh from an unreviewed
   candidate merely to make the validator pass.
2. Lint .gitlab-ci.yml with the destination GitLab CI Lint API before enabling
   any pipeline. Local YAML validation cannot prove instance-specific includes,
   licensed features, protected-environment rules, or runner availability.
3. Run a merge-request pipeline with no secrets, then a manual database and E2E
   validation against disposable test resources.
4. Run a release branch through staging with disposable projects. Inspect the
   exact-SHA health response and staging artifact before protecting the job.
5. Configure and test production approval with a non-production environment
   clone. Do not point the first destination run at a live database.

The Vercel path keeps the two-app deployment and exact hosted revision checks.
Vercel CLI authentication still requires VERCEL_TOKEN; runtime OIDC does not
replace it. Supabase migrations remain CLI-ledgered, and product request,
database, and Inngest execution stay on their existing services rather than on
CI runners.

Exact historical secret exceptions
----------------------------------
The production secret scan uses Gitleaks 8.24.3 default rules and passes
ci/gitlab/gitleaks-history.ignore explicitly through scan-secrets.sh. Its 28
commit-qualified fingerprints cover 17 independently proven local fixtures,
8 noncredential detections, and 3 derived helper checksums. gitleaks-history-exceptions.json documents every
row's reason, review ID, rule, path, line, commit, blob SHA-256, and authority
SHA-256. Each derived-checksum row additionally proves that its captured value
equals SHA256 of the exact referenced helper Git blob at the detection commit.
The contract now stores hashes separately from paths to avoid confusing API or
secret-related filenames with credential assignments. The prior migration credential review is private; its content hash
binds the approval without publishing credential values or private records.

No new path, rule, global fingerprint, or future commit exception is authorized.
The runtime checker validates the exact count, membership, and historical blobs.
The finite pipeline contract binds both exception files, the checker, and the
explicit scanner command; changes require independent review and contract refresh.
The actual scanner test proves a new credential in apps/main/.env.example still
fails at the same rule and line in a new commit, and removing an old fingerprint makes its exact historical finding fail.
Use ci/gitlab/scan-secrets.sh for the complete current Git history scan.

The supported commit-fingerprint mechanism is defined by Gitleaks v8.24.3:
https://github.com/gitleaks/gitleaks/blob/v8.24.3/detect/detect.go

Provider parity safety decisions
--------------------------------
Database isolation writes the provider-neutral CRITICAL_DB_OUTPUT receipt at
ci-receipts/isolation-preflight.env. Both run_main_rls and run_rag_scope must be
true before ledger checks or either reset. The source preflight retains its
GITHUB_OUTPUT fallback for GitHub consumers. Failed or missing decisions stop
the job; receipts are retained as GitLab artifacts, including failed runs.
Nightly mode invokes the existing idempotent seed-tier2-test.ts after main
migrations and before main suites. A seed failure remains a reported failure
while independently prepared main and RAG suites still run, preserving results
for tests that do not depend on the seed. Nightly uses the original local Stripe
HMAC placeholders and does not require a hosted APP_BASE_URL or live Stripe key. Every stage is
recorded in nightly-status.tsv; any failure or unassessed required stage makes
the aggregate red and emits no success SHA. RLS/grants and focused checks keep
their own outcomes and cannot suppress either independently ready full suite.
Production drift likewise retains all three read-only check statuses even when
an earlier check fails, then fails the aggregate. Both status files are retained
as GitLab artifacts.

The contracts canary compares response.body key paths and primitive types, as
the original workflow did. Fresh response IDs, timestamps, and generated text
do not indicate schema drift. Missing or newly recorded fixtures and changed
response shapes fail and write contract-drift.txt. Malformed JSON also fails.

Bot-authored code and workflow changes require both current-head audit markers.
Author names confer no exemption. Since D-395 the documentation-only path rule is
narrowed, not removed: a doc-only MR still requires prepr-audit:v1 and is exempt
only from d091-audit:v1, and "documentation" excludes apps/main/content/help/**,
.claude/**, .agents/**, .codex/**, and anything under docs/ or specs/ without a
document extension. An empty or concealed path list fails closed and requires both
markers. Path classification disables rename detection so moving application
source into docs still requires audits for the deleted source path. The roundtrip
harness checks this rename, docs-only changes, every excluded tree, and all three
former bot names against large application diffs and workflow-only diffs without
live APIs.

Git metadata environment boundary
---------------------------------
Every effective before_script rejects inherited Git repository, index, object,
replacement, shallow and configuration overrides before setup. Direct production
helpers repeat the same check; the four GitLab comparison CLIs check before Git
reads. Empty values are rejected, and diagnostics contain names only. No global
Git configuration or trust is changed. CI transport settings such as GIT_DEPTH
remain permitted. Run node ci/gitlab/test-git-metadata.mjs for the real replacement
tree/missing-audits falsifier and per-entrypoint checks. Nightly RAG options must
reach Vitest without an extra pnpm separator; node ci/gitlab/test-nightly-arguments.mjs
checks the installed pnpm/Vitest transport and the regressed argument shape.

Owned-service process ceiling and runner recovery
------------------------------------------------
The database_isolation and e2e_local jobs require the project-scoped
owned-atc-isolation runner tag and a digest-pinned rootless Docker service.
Keep heavy-profile runner concurrency at one, job limits at 3 GiB/3 CPUs, and
service limits at 2 GiB/1 CPU for one measured bootstrap-capacity trial. This
rule covers the heavy profiles only; the separate owned-light process runs at
concurrency 2 and never serves these jobs. The separate
build-only profile remains unchanged. Keep the 2-GiB value only if the clean
pre-auth baseline has at least 256 MiB headroom, GoTrue becomes healthy within
90 seconds with no new memory-max, OOM or PID-denial events, and final cleanup
succeeds. If a clean run falsifies the memory-pressure hypothesis, stop capacity
increases and diagnose the bounded GoTrue/DB startup path before another trial.

GitLab Runner 19.4.1 has no native service PID-limit setting. The supported
service_cgroup_parent setting places this profile's service below the dedicated
/sys/fs/cgroup/atc-owned-services parent, whose kernel pids.max must be 512.
This is a shared upper bound on kernel tasks (including threads); an inner
application container's requested PID limit is not proof of enforcement.

Provision and verify that parent before admitting a service. A Docker
ExecStartPre check must fail when required controllers, ownership, quiescence,
limits or historical denial counters are wrong. Keep the parent and service
pids.events.max counters at zero; do not subtract a post-start baseline to hide
startup denials. Retire/recreate a dirty parent only during verified quiescence,
preserving the previous failure and identities for reconciliation.

The job/helper reads /run/atc-service-pids through volumes_from using the full
immutable ID of a never-started carrier container and an explicit :ro suffix.
The carrier has only the exact parent bind, recursively read-only with private
propagation. Do not put this bind in ordinary runner volumes: that would also
expose it to the privileged rootless service. Neither the service nor inner
application containers receive this host mount or an outer Docker socket.

The production observer must prove that the live service witness's cgroup is
the parent's sole descendant using kernel device/inode identity, authenticated
mounts and fresh source/job/run evidence. Report the direct limit separately
from the proven inherited upper bound. A missing/replaced carrier or parent,
extra descendant, writable mount, denial, or changed baseline invalidates the
run; cleanup must still execute. The full database/browser results remain
required in addition to resource proof.

The private migration recovery bundle contains the reviewed parent provisioner,
Docker restart check, paused runner installer, configuration backups and
independent proof records. Recreate those dependencies before starting these
two jobs; do not copy runner tokens or database credentials into this repository.
Validate the actual new runner and mount topology before activation. A successful
source test or saved configuration alone does not prove a restored runtime.
