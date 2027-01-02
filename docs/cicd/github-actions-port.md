# GitHub Actions port — design and cutover checklist

Tracking issue: #663. Status: in progress — this file says what exists, what is proven, and what
is still to build. Update it as stages land; delete the checklist once cutover is done.

## Decision

ATC moves from `gitlab.com/harvieux-enterprises-group/atc` to `github.com/John-ATC/atc`, and CI
moves from the owned Mac runners to GitHub-hosted runners (operator, 2026-12-08). The repository
becomes public at cutover. GitLab stays as a mirror. aop, Harvey and ci-infrastructure do not move.

## Approach

The `ci/gitlab/*` helpers are mostly host-neutral: they read `CI_*` variables and run in a pinned
image. So the port reuses them instead of rewriting them.

- `ci/github/env.sh` maps the Actions context onto the `CI_*` names the helpers read.
- `ci/github/before.sh` is the GitLab `before_script`, one step per job.
- `.github/actions/setup-job` runs both after checkout.
- `.github/workflows/verify.yaml` holds the jobs. Each runs its GitLab namesake's commands in the
  same image (`node:24-bookworm`, same digest).
- Only what truly differs is ported: the audit gate (`ci/github/verify-audit-markers.sh`), its
  publisher (`ci/github/post-audit-comment.sh`) and job selection (`ci/github/classify.mjs`,
  which reads the allowlists out of `.gitlab-ci.yml`).

While both pipelines exist, a change to a job's commands belongs in both `.gitlab-ci.yml` and the
workflow. Nothing checks that yet.

### Differences that matter

| Topic | GitLab | GitHub |
| --- | --- | --- |
| Audit notes | MR notes, single-member private project | PR comments; the gate keeps only comments from the repository's owner or a collaborator (`OWNER`/`COLLABORATOR`: on a user-owned repository, exactly the accounts that can push), because the repository is public |
| Diff base | `diff_refs.base_sha` | merge base with the target's current tip, fetched in the job and by the publisher |
| Skipping heavy jobs on doc-only changes | `rules: changes:` | `classify` job outputs; one required check, `verify`, fails if any needed job failed or the classifier did not finish |
| Who may report the required check | no named check: "Pipelines must succeed" reads the whole pipeline | only the GitHub Actions app: `dev`'s protection names it with the check (`github-actions`, id 15368) since 2027-01-01 (#789). By GitHub's documentation a result named `verify` from another app no longer counts; not tested here. Anything posted with a workflow's token still comes from that app, so this does not stop a workflow on a branch from reporting `verify` itself, nor a pull request from editing the workflow it runs (#669). Read the setting with `gh api repos/John-ATC/atc/branches/dev/protection --jq .required_status_checks.checks` |
| Unrebased merges | semi-linear merge method | not enforced since 2026-12-09 (D-415): the Verify run on `dev` after each merge is the safeguard |
| New workflow files | — | `.yaml`. The seventeen GitHub-era `*.yml` files, the migration record `ci/gitlab/verify.rb` pins, live in `ci/legacy-github-workflows/`, where GitHub never reads them; `verify.rb` fails if any `*.yml` appears in `.github/workflows/` |
| `@harvieux/verify-guard` | installed with the job token | not installed (optional dependency, private GitLab repo); no CI job calls it |

## Stages

1. **Verify stage** — built: thirteen jobs ported from GitLab, plus `classify`,
   `github_port_tests`, `acceptance_gate` (stage 6) and the `verify` gate. Observed on hosted runners in
   `John-ATC/atc-ci-sandbox` (a private scratch repository, so the links work only for its owner):
   - push run 48225444770: every job that runs on a push passed.
   - pull request #1 (documents only), run 48224155347: heavy jobs skipped; `audit_marker_gate`
     failed with no marker, failed again with an undismissed must-fix finding, and passed after
     `post-audit-comment.sh --dismiss` and a re-run of the job.
   - pull request #2 (this port's whole diff), run 48227298010: `memory_guard` passed;
     `classification_guard` and `dependency_review` failed for real reasons, both fixed in the
     same change (a test that looked like a document reader; three high-severity advisories).
   Not observed: a pull request from a fork, and `persist-credentials: false` (see below).
2. **Integration and browser** — partly built, in `.github/workflows/integration.yaml`.
   - `e2e_local` — built. Observed in the sandbox on an ARM64 hosted runner: run 48403872095
     passed (58 browser tests passed, 27 skipped by the suite itself); run 48404799425, the same
     content plus one seeded failing test, failed. The sandbox is private and on the free plan, so
     those runs carried two sandbox-only changes that are not in this repository: its `dev` was
     treated as protected (it cannot be protected there), and the checkout kept its token (the
     target-branch fetch needs one in a private repository).
   - `test_database_drift` — built **for the RAG target only**. It runs on pushes to `dev`, on an
     ordinary hosted runner (no Docker), and compares the RAG database's row-level-security
     policies and grants with the snapshots in `db/`. What it does and does not cover:
     - **RAG:** on GitLab `SUPABASE_RAG_TEST_DB_URL` names the shared, live RAG database, and the
       operator chose to keep checking it read-only (#685). The job reads one stored secret, that
       address, for a login with no table privileges, from the Environment `test-drift` (`dev`
       only). GitHub's Environment cannot be called `monitoring/test-drift` (the slash breaks the
       tooling that stores its secrets), so the job sets `CI_ENVIRONMENT_NAME` to that name
       itself and `test-drift.sh` checks it unchanged.
     - **Main: not checked.** The main app's test database does not accept connections (#689).
       The job asks for this by name, `ATC_TEST_DRIFT_TARGETS: rag`; `test-drift.sh` then runs
       both checks with `--target=rag`, prints that main is not checked, and writes
       `"main":"not-checked"` into `ci-receipts/test-drift.json`. Without that variable both
       addresses are still required (GitLab's behaviour), and with it a stored main address is
       refused, so the line has to be deleted when #689 is resolved. An unset RAG address fails
       both checks: with an explicit target, "no target checked" is a failure.
     - **Reset guard (#685):** `prepare-test-db.sh` asks `ci/gitlab/reset-target-guard.mjs`
       before its first database command, and `scripts/ci-reset-test-db.ts` asks it again before
       it connects. The URL decides, never the target or the variable's name:
       - the job's own local database (`docker`, `localhost`, `127.0.0.1`, `[::1]`) is allowed;
       - any other database is refused under either target unless `ATC_SHARED_RAG_PROJECT_REF`
         names the shared RAG project, the URL shows which Supabase project it reaches (a direct
         `db.<reference>.supabase.co` host, or a pooler host with the reference in the user
         name), and that project is a different one;
       - a URL that contains the shared reference anywhere is refused;
       - a URL that the reset client could read differently from the guard is refused: any
         parameters or fragment, more than one `@`, several hosts, a percent-encoded host. A raw
         IP address or an unfamiliar host name shows no project, so it is refused too.

       The reference is not committed here. No job on GitHub prepares a remote database today
       (`database_isolation` prepares its own, at `docker:15432`), so the variable is set
       nowhere yet. **Any job that resets a remote database must set it** — the scheduled jobs
       (#666), and GitLab's nightly job if it is ever run again — or both its main and RAG
       preparation fail closed. A test database URL stored with `?sslmode=…` or other
       parameters has to be stored without them.
     - **Observed** in the sandbox, with the drift job alone and the sandbox-only changes
       described for `e2e_local`: run 48466592315 printed `[rag] no drift` for both checks and the
       not-checked notice (receipt `rls: 0, grants: 0`); run 48466884493, with two lines added to
       the committed `db/rls-snapshot-rag.sql` and nothing changed in the database, failed with
       `[rag] RLS DRIFT DETECTED` (receipt `rls: 1, grants: 0`). Not observed: a run on this
       repository's `dev`, and the guard refusing a real reset (unit tests only).
     - Since #721 the job runs the script through `ci/github/run-withheld.sh`: the log shows the
       receipt (which check failed) and not the differing policy or grant lines, because this
       repository's logs are public. The notice that main is not checked is no longer printed
       either; the receipt's `"main":"not-checked"` says it. The runs listed below predate that.
   - `database_isolation` — built. The whole job passed in the sandbox on 2026-12-10 (run
     48568901691, with the #696 changes); the paragraph after this one says what
     #696 changed. Before #696 six families passed and the seventh, the live cross-tenant probe,
     failed. That earlier state was observed in the sandbox on
     an ARM64 hosted runner, run 48441862249: `rls-snapshots` and `grants` report no drift for
     main and RAG; `main-rls` 38 passed; `stripe-webhook` 10 passed; `rag-retrieval-scope` 9
     passed; `ledger-objects` 3 passed; `cross-tenant` 18 passed, 1 failed. The failing test is
     the live probe, which reached a tenant for the first time and reports non-404 answers,
     server errors and an app that stops responding; no cross-tenant data was observed (#696).
     Run 48442898815, the same content plus one seeded migration granting `anon` read access to
     a table, failed at the `grants` family (main: drift detected) with `rls-snapshots` accepted.
     The families run in order and stop at the first failure, so the later ones were not
     attempted in that run. Run 48461877520 repeated the first result with the Anthropic, OpenAI
     and Inngest values made in the job and the Inngest client pointed at an unreachable address:
     the same six families passed (`cross-tenant` 19 passed, 1 failed: the failure is still the live probe, #696; the extra pass is the unit test added for the probe's tenant-host guard). Both runs carried the sandbox-only changes described for `e2e_local`,
     plus a redacted runtime-log tail and one log line in the health route. Not observed:
     whether the per-run GitHub App key would be enough for a family that called GitHub (none of
     the seven does).

     What #696 found and changed, from four sandbox runs on 2026-12-10. Run 48553366508 (probe
     able to outlive the dev server's restart, nothing else changed) reached all 350 routes and
     listed 57 failures: 28 were the probe's own empty request bodies, 10 were routes that answer
     501 or 204 on purpose, and the rest were missing job settings and route defects. Run
     48555901748 put one route defect back on purpose and the probe went red on it, which is the
     evidence that the probe can fail. In run 48557266166, with every route fix, all seven families were accepted
     (`cross-tenant` 24 passed) and the job still failed, at the launcher's last check that
     nothing it started is still running: the killed app processes stay in the process table,
     because the container's first process never collects them (reproduced on its own in run
     48567339578). Run 48568901691 added a check that counts running processes only, and the job passed. These
     runs carried the same sandbox-only changes as the earlier ones, plus the trigger for a
     `sandbox/696-*` branch and a log line per probed route. The first run on this repository's
     `dev` is recorded on #696, because the job runs only after a merge.

   What differs from GitLab for `e2e_local`:

   | Topic | GitLab (owned runner) | GitHub (hosted runner) |
   | --- | --- | --- |
   | When it runs | manual job on a push to `dev` or a release branch, after `typecheck`, `lint` and `unit_tests` | every push to `dev` or a release branch, alongside the Verify workflow (a job cannot wait on another workflow's jobs; the pull request already passed `verify`) |
   | Pull requests | never | never: the workflow has no `pull_request` trigger, so no run for a pull request, fork or not, can reach its Environment |
   | Docker | `docker:28.5.1-dind-rootless` service | `docker:28.5.1-dind` (rootful, digest pinned, `--privileged`): the rootless image cannot start on a hosted runner. The daemon is discarded with the job's VM |
   | Resource containment proof | `owned-resource-bounds.mjs e2e baseline` and `final` must pass | skipped by `ci/gitlab/e2e-resource-bounds.sh`, only when `GITHUB_ACTIONS=true`, `RUNNER_ENVIRONMENT=github-hosted` and `GITLAB_CI` is not `true` (so a self-hosted GitHub runner is still measured). The proof shows the job stayed inside the cgroup it shares with other jobs on the operator's machine; a hosted VM is used once and shared with nothing |
   | GitHub App key | stored variable `ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64` | an RSA key generated in the job and discarded. The app id is the placeholder `0`, so no key could authenticate; the app only needs a well-formed one to start. The job holds no secret |
   | Serialising runs | `resource_group: atc-local-e2e-service` | none: each run has its own VM and daemon, and a `concurrency:` group would drop a waiting run when a newer one arrives |
   | Job id | `CI_JOB_ID` | the job's check run id (`job.check_run_id`), so two jobs of one run never share container or receipt names |
   | `DOCKER_HOST` | job variable | never set at job or workflow level: the runner's own Docker client inherits it and every step fails. `e2e-local.sh` exports it for itself |

3. **Deploy and release** (#665) — part 1 built: `.github/workflows/release.yaml`. The production
   deploy is part 2 and does not exist yet. No release pipeline has ever run on either host (the
   last production deploy was by hand, D-406), so this is built for the first time, not moved.

   **Decisions** (operator, 2026-12-10, on #665):
   - The release identity is an access token that expires, with a warning before it does.
   - `John-ATC` is the required reviewer of the `production` Environment. Agents never approve.
   - Staging is dropped: no `deploy_staging`, no `staging.sha`. Production will be gated on
     Verify, `database_isolation` and `e2e_local` for the exact commit.
   - No release until `database_isolation` is green (#696). There is no override.
   - Tags are the record of what was released. `main` is not moved.
   - The up-to-date rule stays off (D-415); creating a release needs a green Verify run on `dev`
     for the exact commit instead.
   - The RAG beta deploy is kept, as a manual job. GitLab's release jobs are retired after the
     port.

   **What is built.** `release.yaml` starts by hand only (Actions → Release → Run workflow), from
   `dev` only, and does the one action chosen. Started from any other branch, its first job,
   `refuse_other_branch`, fails the run; otherwise every job would be skipped and the run would
   look green.

   | Action | GitLab job | What it does | Refuses when |
   | --- | --- | --- | --- |
   | `create_release_branch` | `create_release_branch` | pushes `release/x.y.z` at a commit of `dev` (default: the head) with the release token, so the push starts Verify and Integration on the branch | the version is not `x.y.z`; the commit is not a full SHA or not on `dev`; the newest Verify run for that exact commit on `dev` is missing, unfinished or not successful; tag `vX.Y.Z` exists; the branch exists at another commit; the token is not stored. If the branch already exists at the same commit, it passes and pushes nothing |
   | `tag_release` | — (GitLab's `deploy-production.sh` tagged) | creates tag `vX.Y.Z` at the exact head of `release/x.y.z` and publishes a GitHub release with generated notes. By hand for now: **part 2 will call it after a successful production deploy** | the branch does not exist; the newest Verify run for that commit (on the branch or on `dev`) is not successful; `database_isolation` did not succeed in the newest Integration run for that exact commit pushed to `release/x.y.z` (latest attempt; missing, unfinished, skipped or failed all refuse, and there is no override, #696); the tag exists at another commit. Run again after a partial success, it creates only what is missing |
   | `release_merge_back` | `release_merge_back` | checks that what was tagged `vX.Y.Z` is in `dev` | the tag does not exist; the tagged commit is not an ancestor of `dev` **and** no merged pull request from `merge-back/x.y.z` into `dev`, from this repository, has a head that contains the tagged commit. The branch name alone is not trusted (#658) |
   | `inngest_sync` | `inngest_sync` | runs `ci/gitlab/inngest-sync.sh` unchanged, in the `production` Environment, so the reviewer approves each run | `INNGEST_API_KEY` is not stored |
   | `deploy_rag_beta` | `deploy_rag_beta` | runs `ci/gitlab/deploy-rag-beta.sh` unchanged from `dev`, Environment `beta-atc-rag` | the newest Verify run for the commit being deployed, on `dev`, is missing, unfinished or not successful (GitLab gated this job on green checks; the check runs in `environment_guard`, because this job's container has no `gh`); any of its five values is missing |

   - **Environments must exist first, with their protection.** A job that names an Environment
     GitHub does not know creates it with no protection. `environment_guard`, which names none,
     runs before every action and reads the Environment's settings and its branch list. It
     refuses unless the Environment is limited to named branches (not "protected branches",
     which would admit any branch protected later) and the names are exactly: `dev` for
     `release-automation` and `beta-atc-rag`; `dev` and `release/*` for `production`.
     `production` must also require `John-ATC`'s approval and must not let administrators skip
     it (`can_admins_bypass: false`). The branch limit is the real control: a workflow edited on
     any other branch cannot reach those secrets. The guard only stops a job from running
     against an Environment that was deleted or loosened.
   - **The token** reaches one step, the push. It is sent in an HTTP header set through the
     environment, never in the URL or the command line, and the push is create-only: it cannot
     move an existing branch. Everything else uses the workflow's own token: reading runs and
     refs, and creating the tag and the release (a tag starts no workflow, so it does not need
     the release token).
   - **`release_token_expiry`** in `scheduled.yaml` (daily, 08:00 UTC, switched on by adding its
     name to `ATC_SCHEDULED_JOBS`) reads the token's expiry from GitHub's
     `github-authentication-token-expiration` response header and fails when the token expires
     within 21 days, is rejected, cannot read this repository, or reports no expiry.
     `report_failure` then opens the issue. A token with no expiry fails on purpose: it cannot
     be warned about, and the decision is a token that expires. It names `release-automation`
     only after `release_token_guard` has checked that Environment as `environment_guard` does.
   - **Release branches run the normal checks.** `verify.yaml` and `integration.yaml` already
     listen for pushes to `release/x.y.z`, and `ci/github/env.sh` maps a token push like any
     other push; nothing needed changing.
   - The GitHub versions of the release steps are `ci/github/release.mjs` and
     `ci/github/token-expiry.mjs`. The GitLab scripts `create-release-branch.sh` and
     `release-merge-back.sh` are untouched and still pinned.

   **Operator steps before the first use**
   1. Create a fine-grained personal access token for `John-ATC`: repository access "Only select
      repositories" → `John-ATC/atc`; repository permission **Contents: Read and write**; nothing
      else. Lifetime: 90 days is the suggestion (the warning starts 21 days before the end).
      Whether pushing a branch also needs **Workflows: Read and write** because the commit
      contains workflow files is **not settled**: GitHub's token documentation says only that
      the Workflows permission is for editing workflow files, and the release branch points at a
      commit `dev` already has, so it edits none. Start without it. If the first
      `create_release_branch` push is refused with a message about workflow files, add
      Workflows: Read and write to the token and run it again (the step is safe to repeat).
   2. Store the token as the secret `RELEASE_TOKEN` in the Environment `release-automation`.
      **Already done (2026-12-10):** the Environments `production`, `release-automation` and
      `beta-atc-rag` exist with the branch limits above, and `production` requires `John-ATC`
      with `can_admins_bypass: false`. None holds a secret yet.
   3. Add `release_token_expiry` to the repository variable `ATC_SCHEDULED_JOBS`, after one
      manual run of it (Actions → Scheduled → Run workflow) is green.
   4. `production`: secret `INNGEST_API_KEY`. **Agents never approve a deployment** — a written
      rule, not one GitHub enforces: agents act as `John-ATC`, the required reviewer, so GitHub
      cannot tell an agent's approval from the operator's. Approve each run yourself.
   5. `beta-atc-rag`: secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_RAG_PROJECT_ID`; variable
      `RAG_BETA_HEALTH_URL`.
   6. A branch rule for `release/*` that blocks deletion and force-pushes already exists; check
      that it lets `John-ATC` create the branch.

   **Part 2 will add** the production deploy: a job in the `production` Environment that runs
   only for a `release/x.y.z` head whose Verify, `database_isolation` and `e2e_local` runs all
   succeeded for that exact commit, waits for the reviewer's approval, deploys, then runs the
   Inngest sync and `tag_release`. It also retires GitLab's release jobs and the interim rule
   about copying releases between hosts.

   **Observed** in the sandbox, where the workflow's own token stood in for the release token
   (it can push but, by GitHub's design, its pushes start no workflow; none started on the two
   branches it pushed):
   - Refusals: no Environment (48553684169); Verify for the commit not finished (48553779385);
     version `9.0` (48558037669); `tag_release` with no branch (48558014360);
     `release_merge_back` with no tag (48558025595); a commit not on `dev` (48561811657); the
     tag already exists (48561563315); `inngest_sync` with no `production` Environment
     (48562209046) and with one that has no reviewer (48562278764); `deploy_rag_beta` without
     its four values (48562355667, after the guard passed).
   - Success at a commit whose Verify run on `dev` was green: `release/9.0.1` created
     (48561041961, no token text in the log); `release/9.0.2` created (48561672325) and the
     same request again pushed nothing (48561941124); `v9.0.1` tagged and published at the
     branch head (48561200910) and the same request again created nothing (48561309379);
     `release_merge_back` passed because the tagged commit is in `dev` (48561415119).
   - Merge-back through a pull request: tag `v9.0.9` on a commit `dev` lacked was refused
     (48558175571); after a pull request from `merge-back/9.0.9` was squash-merged and its
     branch deleted, the same check passed, naming the pull request (48562080009).
   - `release_token_expiry` with no token stored failed and `report_failure` opened an issue
     (48557866932).
   - The first push failed with HTTP 400, "Duplicate header: Authorization": the sandbox's
     checkout keeps its credential, and git sent that header and the token's. The push now
     resets any stored header first; this repository's checkouts keep none, but the push no
     longer depends on that.

   Round-1 changes, observed in the sandbox, which holds `release-automation` and `beta-atc-rag`
   with a `dev` branch limit and `production` with none:
   - `release_token_guard` passed reading `release-automation`'s settings and branch list with
     the workflow's own token, then `release_token_expiry` failed on the missing token
     (48566165618).
   - A run started from another branch failed at `refuse_other_branch`, every other job skipped
     (48566442242).
   - `tag_release` for the existing `release/9.0.1` was refused because no Integration run
     exists for that commit on the branch (48566450052).
   - `deploy_rag_beta`, with the check first placed in its own job, failed with no answer:
     that job's container has no `gh` (48566456697). The check moved to `environment_guard`,
     and a missing `gh` is now named in the error (`ENOENT`).
   - `deploy_rag_beta` again, from `environment_guard`: refused because the Verify run for its
     commit on `dev` had not finished; the deploy job was skipped (48566920487).
   - `deploy_rag_beta` pass path: guard and Verify check passed for the sandbox `dev` head, then
     `deploy-rag-beta.sh` refused because no Vercel values are stored (48571034583).

   **Not verified**
   - The guard's refusals against the real repository: proven by tests with recorded answers
     shaped like the settings read back from the real Environments on 2026-12-10; the private
     sandbox cannot hold a required reviewer. That the workflow's own token can read the branch
     list was seen only in the sandbox.
   - `database_isolation` passing on a release branch, and the jobs list of a real Integration
     run: no release branch has had an Integration run yet. The `isolation-tests` Environment
     admits `release/*`, so the job can run there.
   - Anything that needs the real token: that a push with it starts Verify and Integration on
     the new branch; that the branch rule on `release/*` accepts it; the expiry header for a
     fine-grained token (the format is taken from GitHub's documentation of the header and is
     parsed strictly, so a different format fails loudly, not silently).
   - `inngest_sync` and `deploy_rag_beta` beyond their refusal without credentials. For the RAG
     deploy in particular: whether a CLI deploy reports its commit to the health check
     (D-406 saw `unknown`), which `check-production-version.sh` requires.
   - The reviewer gate itself: the private sandbox cannot enforce Environment rules.
   - `release_merge_back` against a real squash-merged pull request whose branch was deleted
     (the comparison uses the pull request's recorded head commit).

4. **Scheduled** — `.github/workflows/scheduled.yaml` (#666). GitLab has no pipeline schedule, so
   none of its scheduled jobs has run since the October move; this is where they run now.

   | GitLab job | On GitHub | When (UTC) | Environment and stored values | State |
   | --- | --- | --- | --- | --- |
   | — (new, no GitLab counterpart) | `test_database_drift`, nightly | 08:00 daily | `test-drift`: `SUPABASE_RAG_TEST_DB_URL` | **on.** The post-merge check repeated on a timer. Added because nothing else notices a change made directly in the live database on a day without a merge. RAG only (#689) |
   | `contract_canary` | `contract_canary` | 09:00 daily | `contracts`: `STRIPE_TEST_SECRET_KEY`, `ANTHROPIC_API_KEY_TEST` | **ported, switched off:** neither value is stored |
   | `prod_drift` | `prod_drift` | 08:00 daily | `prod-drift`: `SUPABASE_PROD_DB_URL`, `SUPABASE_RAG_PROD_DB_URL` | **ported, switched off:** no read login exists for the production main database |
   | `supabase_advisor` | `supabase_advisor` | 09:00 Mondays | `supabase-advisor`: `SUPABASE_ACCESS_TOKEN` | **ported, switched off:** the token is not stored |
   | `nightly_full_test` | — | — | — | **not ported.** It resets two remote test databases and runs the full suites against them. The main one does not exist (#689), and the RAG one is the shared, live database, which the reset guard refuses (D-417). `database_isolation` runs the isolation suites against a database it starts itself after every merge |
   | `dependency_updates` (Renovate) | — | — | — | **dropped.** Operator decision on #666: Dependabot, not Renovate. `.github/dependabot.yml` stays paused (`open-pull-requests-limit: 0`) until the operator decides how a Dependabot pull request is audited and merged, so no dependency-update mechanism is active today |

   08:00 UTC is 02:00 Central in winter and 03:00 in summer; 09:00 UTC is 03:00 and 04:00. These
   are the times the pre-October workflows used. GitHub starts a scheduled run late when it is
   busy, and stops scheduling a public repository's workflows after 60 days without a commit.

   - **Switching a job on.** A scheduled run executes `contract_canary`, `prod_drift` or
     `supabase_advisor` only if the repository variable `ATC_SCHEDULED_JOBS` lists it
     (comma-separated, no spaces, for example `prod_drift,supabase_advisor`). Unset, only the
     drift job runs. The job `schedule_gate` reads the variable in every run and fails on
     anything but those three names written exactly (a space, `prod-drift`, a capital letter, a
     name twice), so a misspelling is reported like any failed job instead of leaving a job off
     in silence; while it fails, no gated job runs on the timer. To switch one on: create its Environment limited to `dev`, store its values
     there, run it once by hand (Actions → Scheduled → Run workflow), and add its name to the
     variable when that run is green. A manual run ignores the variable, even a malformed one,
     and fails at `require-vars.sh` when a value is missing; it never passes on an empty one.
     - `contracts`: a Stripe **test-mode** secret key (the step refuses any other; the recorder
       creates objects in the test account) and an Anthropic key with a low spend limit (the
       recorder makes real, small model calls every night). Nothing is shared with
       `isolation-tests`: Environment secrets are not visible outside their Environment.
     - `prod-drift`: two read-only database addresses. The RAG one can be the `ci_drift_reader`
       address already in `test-drift`, because production's RAG database is that same database.
       The main one needs a new login on the production main database. A login with no table
       privileges is enough for the policy and grant checks but **not** for
       `check:ledger-objects:main`, which reads `supabase_migrations.schema_migrations` (so:
       `USAGE` on that schema and `SELECT` on that table) and `information_schema.columns`, which
       lists only tables the login holds some privilege on. What that check needs beyond the
       ledger table has not been tried against a restricted login.
     - `supabase-advisor`: a Supabase access token that can read the advisors of the two projects
       in `.github/supabase-advisor-config.json` (the pre-October workflow asked for
       `database:read` and `advisors_read`).
   - **Public logs.** `test_database_drift` (here and in `integration.yaml`), `prod_drift` and
     `supabase_advisor` run their check through `ci/github/run-withheld.sh`: the output goes to
     a file on the runner, which is discarded with it, and the log shows only the receipt (check
     names and exit codes) and whether the check passed. A difference in a live database's
     policies or an advisor finding describes an unfixed weakness, and this repository's logs
     and artifacts are public. The detail is read by running the underlying checks locally, with the matching
     address in the environment (the wrapper scripts `test-drift.sh` and `prod-drift.sh` refuse
     to run outside CI): `pnpm rls:check:rag` and `pnpm grants:check:rag` for the RAG database
     (`SUPABASE_RAG_DB_URL`); `pnpm rls:check`, `pnpm grants:check` and
     `pnpm check:ledger-objects:main` for production (`SUPABASE_DB_URL`,
     `SUPABASE_RAG_DB_URL`); the advisor command is in `docs/runbooks/supabase-advisor-check.md`. The cost:
     a failure that is not a finding (a refused connection, say) is equally invisible in the
     log. This differs from GitLab, where the output was in the job log and, for the advisor, in
     an artifact. `contract_canary` does print and upload its result, `contract-drift.txt`: it
     holds file names, key names and value types of the recorded responses, never a value
     (`ci/gitlab/compare-contract-schemas.mjs`).
   - **How a failure reaches the operator** (acceptance 4). The last job, `report_failure`, runs
     when any other job, `schedule_gate` included, failed or was cancelled. Only one reporter
     runs at a time, so a manual run that overlaps the timer cannot open a second issue for the
     same job. It opens one issue per failing job, titled
     `Scheduled job failing: <job>` and labelled `scheduled-job-failure`, or comments on that
     issue if it is already open. GitHub then notifies the operator as it does for any issue.
     The text is the job's name and a link to the run, nothing else. It is the only job with
     `issues: write`. The pre-October workflows pasted the drift or the advisor output into the
     issue; that is not done here because issues are public.
   - **The audit gate and dependency pull requests** (acceptance 3).
     `ci/github/verify-audit-markers.sh` exempts no author: a Dependabot pull request needs the
     same markers as any other. There is nothing to match to an author until the operator
     decides how those pull requests are audited.
   - **`test-drift.sh`** now accepts a scheduled or manual run as well as a push; the branch,
     protection and scope conditions are unchanged. The script is shared, so the same holds on
     GitLab: its `test_database_drift` job has push-only rules today, but a rule added there for
     a schedule or a manual pipeline would no longer be refused by the script.
   - **Observed** in the sandbox, with the timer set to every five minutes and the sandbox-only
     changes described for `e2e_local`:
     - manual run of `test_database_drift`, run 48476690931: green, `[rag] no drift` twice.
     - manual run of `contract_canary` with no Anthropic key stored, run 48476315028: failed at
       `require-vars.sh` naming the missing variable; `report_failure` opened sandbox issue 4.
       Run 48476687809, the same again: it commented on issue 4 instead of opening another.
     - the gate, through a sandbox-only manual stand-in for the 08:00 timer (same expression,
       with "this is the 08:00 timer" replaced by a manual choice): with the variable unset, run
       48481870872 ran the drift job and skipped `prod_drift`; with near-miss names
       (`prod_drift_x,xprod_drift`), run 48482114761 skipped it again; with
       `supabase_advisor,prod_drift`, run 48482347032 ran it, it failed at `require-vars.sh`
       for its two missing addresses, and `report_failure` opened sandbox issue 5.
     - the variable check, added after those runs: with `prod-drift, contracts` in the variable,
       run 48484560253: `schedule_gate` failed naming two unknown entries, `report_failure`
       opened sandbox issue 6, and the manually chosen drift job still ran and passed, its log
       showing the receipt and no check output. With the variable removed, run 48484814755:
       gate and drift green, nothing reported. The gated jobs reading the gate's answer on a
       timer is covered by the pinned expression only; the stand-in runs above used the earlier
       expression.
     - **GitHub's own timer started no run in the sandbox in fifty minutes of waiting**, so a
       real `schedule` event, and the match of a job to its `cron` line, is not observed.
   - **Observed here after the merge** (2026-12-10, `dev` at b5d8995a): a manual run of
     `test_database_drift` in this workflow passed with the three gated jobs skipped (run
     48487502068), and the post-merge copy of the same step in `integration.yaml`, now behind
     the wrapper, passed in Integration run 48487399911.
   - **Not verified:** any run started by GitHub's timer, here or in the sandbox (the first here
     is the night after the merge: check that it appears); `contract_canary`, `prod_drift` and `supabase_advisor` beyond their refusal to run
     without credentials, since no credential exists to run them with; a job that times out
     (assumed to report as cancelled or failed, both of which are reported).
   - **Pre-October scheduled workflows with no GitLab job.** They are in
     `ci/legacy-github-workflows/` and do not run:
     - `dependency-ignore-watch.yml` (monthly): opened an issue when a held-back major version
       became installable. Not ported; GitLab listed it as a disclosed gap. It only matters once
       Dependabot is switched back on.
     - `dependabot-regression-detector.yml`, `dependabot-retry-ci.yml`,
       `dependabot-update-branch.yml` (daily or six-hourly): labelled, retried and rebased
       Dependabot pull requests. Not ported; they belong to the decision on how those pull
       requests are handled.
     - `codeql.yml` (weekly and on pull requests): not ported. Verify runs Semgrep
       (`semgrep_source_analysis`) instead.

5. **Dev head watch** — `.github/workflows/dev-head-watch.yaml` (#769), GitHub-only. Every hour it
   reads the newest Verify and Integration run of `dev`'s head commit. A red one (failure,
   timed out, startup failure or cancelled) opens the issue `The default branch is red`, labelled
   `default-branch-red`, or comments on it while it is open, and fails the watch's own run. The
   watch closes the issue once Verify and Integration have both passed on the head. A head with no
   Verify run 15 minutes after its commit gets one started (`verify.yaml` takes
   `workflow_dispatch` for this). A run started that way has no pull request, so it skips
   `audit_marker_gate`, `acceptance_gate` and `classification_guard`; on any branch but the default one `verify` fails it
   (#786), because its result lands on a pull request's head commit under the required name. In the
   one probe (PR 788) GitHub kept reading the pull request's own result; that choice is not
   documented, so the refusal does not rely on it. A head with no Integration run 2 hours after its commit raises the
   same issue and fails the watch (#775), so that a person starts one by merging or pushing to
   `dev`: `integration.yaml` reads Environment secrets and has no manual trigger, so the watch
   cannot start it. Before that a missing Integration run is only printed. The job has no
   checkout and no secret: its script is in the workflow file, and its token has `actions: write`,
   `contents: read` and `issues: write`. Not yet proven on GitHub: the first scheduled run, and a
   Verify run started by `workflow_dispatch`, can only happen after the workflow is on `dev`.

6. **Acceptance gate** — job `acceptance_gate` of `verify.yaml` (#770), GitHub-only and required
   from its first day (operator decision, 2026-12-31): `verify` needs it, so branch protection did
   not change. `ci/github/acceptance-gate.mjs` reads the live pull request, its commit messages and
   the issues it references through the API, and fails unless every acceptance criterion has one
   line in the description's `## Issues` section. `.github/pull_request_template.md` has the line
   forms.

   - **References.** `refs #N` (or `Refs: #N`, `Implements #N`, or the sweep executor's
     `Completed: #N`) means this pull request finishes the issue; `part of #N` means the issue stays open, and only then may a criterion be
     `not in this PR`. Any other `#N` in the section fails, so `refs #1, #2` cannot hide the second
     issue, and so does a `refs` or `part of` elsewhere in the description that the section does
     not repeat, or one in the title or a commit message. In those places every number of a list
     ("refs #1, #2; #3") counts. A pushed message cannot be edited, so list its issue in the section,
     as `part of` with `not in this PR →` lines when it is not finished here. If its number is no
     issue of this repository (never filed, deleted or moved), the change needs a new branch without
     that message; if it is a pull request, `refs #N` alone is enough, because a pull request has
     nothing to account for. With no reference the section must say `None`, which is refused beside
     a reference; any line that starts with that word says it.
   - **Criteria** are the top-level list items (bullets, numbers or task-list items) that GitHub
     renders under a heading, or a bold or `Acceptance:` label, starting with "Acceptance". A
     nested item belongs to its parent. A headed section ends at the next heading of its level or
     higher, a labelled one at the next heading. Several sections are numbered on, those inside a
     code block last (issues imported from the old account keep their original text in one). A
     section that is one paragraph is one criterion, `#N.1`. An issue with no section needs the
     line `#N: no acceptance section — <what was checked>`. Only the issue's description counts, not
     its comments.
   - **Criteria that cannot be counted** fail the gate until the issue is edited so that each is a
     top-level bullet under an `## Acceptance` heading:
     - the second mark of a series ("2.", "2)", "(b)", "ii.") in a paragraph, a bullet or a nested
       item of the section, or in a label ("(b) Import: …"). The gate does not judge what the series
       is, so a numbered note, and lettered choices or details of one criterion, are refused too:
       leave the marks out. Code samples and tables in the section are checked as well
       (`merge(a, b)` is refused), except a fenced sample inside an imported issue's code block;
     - several paragraphs and no list;
     - a bold paragraph or another label's list after a labelled section. Another labelled paragraph
       there ("Why deferred: …") is taken to be something else, not a criterion, and only its label
       is checked for a series. One that starts with "Acceptance" ("Acceptance evidence: …") counts
       as one more. When it has no line, the message says so: start the paragraph with another word
       ("Evidence: …") if it states no criterion, or give it its own line;
     - a code fence inside an imported issue's code block that is not closed by the marks that
       opened it;
     - an issue with no section whose text has the word "acceptance" anywhere: if it states no
       criteria, take the word out.

     On 2027-01-01 this refused 15 of 136 open issues: the ten listed in #784, and five with a
     series mark, listed in #796. Those five were reworded the same day, which left the ten.
   - **Evidence, question and reason texts** need 10 visible characters: spaces, zero-width and
     other invisible characters do not count.
   - **Issues cited as holding work** (`split →`, `not in this PR →`, `remainder:`, and every `#N`
     in the follow-ups section) must exist, be open and not be a pull request.
   - **Closing keywords** are refused in the title, the description and every commit message (the
     squash commit is filled from those). Until this job only `pre-pr-reviewer` looked for them.
     The match is as blind as GitHub's: "does not close" is refused too, and so is a keyword quoted
     in backticks. A line ending in "fixed" or "closed" just above a `#N.k:` line is refused as
     well, because GitHub links that `#N`: end it with a full stop.
   - **250 commits** or more fail the gate, because GitHub lists no more of a pull request's
     commits and a later message would go unread: move the change to a new branch
     with fewer commits.
   - **A revert pull request** needs its Issues section written by hand: GitHub's default
     description ("Reverts …") has none, so it fails.
   - **Exempt:** a pull request opened by Dependabot itself (operator decision, 2026-12-31): the API
     gives its author as login `dependabot[bot]`, type `Bot`. The exemption covers every rule above,
     closing keywords included, because its descriptions quote upstream changelogs. The audit gate
     still exempts nobody.
   - **What it does not judge:** whether the evidence is true. That stays with
     `acceptance-verifier`.
   - **Trust.** The job checks out the default branch and runs its copy of the script. No file of
     the pull request runs in it, except in the one that introduces the script. The token can only
     read, there is no secret, and the texts reach the script as API data. No message quotes them,
     because the log is public and the runner acts on some log text. The workflow file itself is
     still the pull request's ("What the gate does not cover").
   - **After editing the description:** an edit starts no run. Re-run the job, which reads the live
     text and re-runs `verify` with it: `docs/runbooks/pr-workflow.md`, "Re-triggering the gate",
     with the job name `acceptance_gate`. The opposite also holds: an edit made after a green run is
     not checked again until the next push or re-run.
   - Observed on pull request 783: the job ran the introducing branch's copy, refused a closing
     keyword in the description and turned `verify` red. Not yet observed: a run of the default
     branch's copy, which needs this on `dev`, and a pull request from a fork.

## What the gate does not cover

On a pull request GitHub runs the workflow, and every script it calls, from the pull request
itself. Only `check-protected-paths.sh`, `risk-triggers.mjs` (both from the base revision) and
`acceptance-gate.mjs` (from the default branch) are not. So a pull request can
rewrite its own `verify` job or delete the author filter and still show a green check. GitLab had
the same residual (D-409), but there every merge request came from the one member; a public
repository accepts pull requests from anyone. What stands in for a technical control:

- Only `John-ATC` can merge, and the agents never merge a pull request whose head is in another
  repository. An outside contribution is reviewed by the operator and re-pushed to a branch here.
- Workflow runs from outside contributors need the operator's approval before they start
  (repository setting, cutover checklist).
- A fork's run gets a read-only token and no secrets.

Moving the gate to a trusted context is #669.

## Cutover checklist

Cut over on 2026-12-09, after stage 1 only, by operator decision: no release is planned, so the
release automation (#665) is ported last. Until then a release is a manual, operator-approved
procedure: the GitLab release jobs cannot run one (that project holds none of the deploy
credentials they need; see the scoping comment on #665). GitLab no longer verifies merges: each merge to `dev` is copied there with
`git push -o ci.skip`.

- [x] Import GitLab issues created since the first import, in order, before any pull request is
      opened in `John-ATC/atc` (issues and pull requests share one number sequence). `#1`–`#671`.
- [x] Sync `dev`, `main`, `release/*` and tags.
- [x] Enable Actions. A legacy `*.yml` workflow cannot be disabled until GitHub registers it. Seven
      registered when the first pull request opened and were disabled then (ci, codeql,
      dependabot-automerge, dependency-review, deploy, e2e, pr-audit-section-check); no secret
      exists in the repository, so none could deploy.
- [x] The other ten (eight scheduled, plus inngest-sync and release) were still unregistered after
      the first merge to `dev` (#672), so they could not be disabled. #674 moved all seventeen to
      `ci/legacy-github-workflows/`, outside the directory GitHub reads, so none can register or run.
- [x] Dependabot version updates paused (`open-pull-requests-limit: 0`) until #666.
- [x] Actions settings: workflow token read-only by default; approval required for workflow runs
      from all outside collaborators.
- [x] Make the repository public.
- [x] Branch protection: `dev` requires the check `verify`. The up-to-date requirement was turned
      off on 2026-12-09 (D-415) and stays off by operator decision of 2026-12-10 (D-424): creating
      a release requires a green Verify run on `dev` for the exact commit instead. `main` and
      `release/*` only refuse force-pushes and deletion; `main` is not moved (tags are the record).
- [x] Port CLAUDE.md, AGENTS.md, the runbooks and the agent prompts from `glab`/MR to `gh`/PR.
- [x] `persist-credentials: false` on every `actions/checkout`. The two target-branch fetches
      (`ci/github/env.sh`, `ci/gitlab/comparison-base.sh`) needed the stored token while the
      repository was private and need nothing now that it is public.
- [x] Point `origin` at GitHub (remote `gitlab` = the old home); keep GitLab as a push mirror.
      GitLab `dev` accepts pushes from Maintainers. The first mirror push (#672's merge,
      `7a958968`) created GitLab pipeline 3173246380 with status `skipped`.
- [ ] Stages 2–4 (#664, #665, #666). Actions secrets come with them (names starting `GITHUB_` are
      not allowed there; the four `GITHUB_APP_*`/`GITHUB_REPO_*` variables need new names).
- [ ] Delete `John-ATC/atc-ci-sandbox`.
- [ ] After a quiet period: remove the legacy workflows, `.gitlab-ci.yml` and the GitLab-only
      contract checks, and rename `ci/gitlab/` (needs operator approval: renames and deletions).

   What differs from GitLab for `database_isolation` (the `e2e_local` table's rows "When it runs", "Pull requests", "Docker", "Serialising runs", "Job
   id" and "`DOCKER_HOST`" apply to it too; its own containment and key rows are below):

   | Topic | GitLab (owned runner) | GitHub (hosted runner) |
   | --- | --- | --- |
   | Job identity | `GITLAB_CI=true` | `checkInputs` also accepts `hostedRunner()`: `GITHUB_ACTIONS=true`, `RUNNER_ENVIRONMENT=github-hosted`, `GITLAB_CI` not `true`. The exact commit, job id, Docker endpoint, Stripe test-mode prefixes and the ban on auth-bypass variables are required on both |
   | Daemon | must report `rootless` and ARM64 | must report ARM64; `rootless` is not required, only when `hostedRunner()` |
   | Resource containment proof | `owned-resource-bounds.mjs` baseline and final must pass; `ci-receipts/owned-resource-bounds.json` | not taken, only when `hostedRunner()`. `ci-receipts/owned-isolation.json` records `"resourceContainment": "not-measured-github-hosted"`. The per-container memory, CPU and process limits are still set |
   | Provider values | hidden variables in the `isolation-tests` scope | the four Stripe test-mode values are secrets of the Environment `isolation-tests`, which only `dev` and release branches may use. The Anthropic and OpenAI keys and the Inngest event and signing keys are random values made in the job, masked and discarded: the probe calls every route as a signed-in tenant user, so a real Inngest key could deliver events to a real Inngest environment (the key available was a production one) and a real model key could spend money. No check family needs a provider to answer |
   | GitHub App key | stored variable `ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64` | an RSA key generated in the job and discarded: the stored one cannot be read back from GitLab. The app id is `0`, so no key could authenticate, and none of the seven check families calls GitHub |
   | Child environment | `GITLAB_CI` is passed to the apps and checks | `GITHUB_ACTIONS` and `RUNNER_ENVIRONMENT` are passed as well, so guards that key on the host behave in the children as they do in the job |
   | Docker network | created with `--internal`; services reached through published ports | created without `--internal`, only when `hostedRunner()` (operator decision, 2026-12-09): a rootful daemon publishes no ports on an internal network, so nothing was reachable. The service containers can therefore reach the internet; they hold only credentials generated for that run |

   Changes made for the port that are not host-conditional, so they apply on GitLab too:

   | Change | Why |
   | --- | --- |
   | `childBase` passes `CI_COMMIT_BRANCH` and `CI_COMMIT_REF_PROTECTED` to the checks (#656) | the consumer's protected-ref gate could never pass without them |
   | The `postgres` template is copied with new connections refused and its sessions ended, then re-admitted; the copy is given the template's owner | the image's `pg_cron` and `pg_net` workers stay attached, and a template may have no other session; the RAG reset role must own `public` |
   | The storage service (`supabase/storage-api`, pinned by digest, 384 MiB) runs so its tables exist before the main migrations | four main migrations create storage policies; the image ships the `storage` schema without its tables |
   | `PGSSLMODE=disable` for the migration push in `prepare-test-db.sh`, only when `ATC_OWNED_ISOLATION=true` | the Supabase CLI allows no fallback from TLS for a non-local host and drops URL parameters; the job's own disposable database serves no TLS |
   | `PLATFORM_PRIMARY_DOMAIN=127.0.0.1` for the owned apps | the launcher probes `127.0.0.1`, and the proxy answers 404 on any host that is not the platform domain |
   | The cross-tenant probe calls tenant B through its own host (`CROSS_TENANT_TENANT_HOST_SUFFIX`), the fixture supplies the tenant's legal name, and the probe has a 20-minute budget in the owned runtime | on the platform host every route answered 401 to a bearer caller, so the probe proved nothing; the dev server compiles each route on first request |
   | `isolation-step.mjs` accepts the `before-receipt` label | `database-isolation.sh` passes it, and every run ended there |
   | The owned apps get `INNGEST_BASE_URL`, `INNGEST_EVENT_API_BASE_URL` and `INNGEST_API_BASE_URL` set to `http://127.0.0.1:18288`, a sink the launcher starts (`startEventSink` in `owned-isolation-gateway.mjs`) that accepts an event and discards it | the job must not be able to send events to a real Inngest environment, whatever key it was given (GitLab supplies a stored one). The SDK (4.5.1) reads its endpoints from these before anything else. Until #696 the address was one where nothing listens, and every route that sends an event answered 500 (observed, run 48553366508), which the probe rightly reports; the sink gives the SDK the answer it needs and delivers nothing. `INNGEST_DEV` is deliberately not set: dev mode would drop the serve endpoint's signature check |
   | The probe waits for the owned runtime to answer again and repeats the request once when a call fails to connect | `next dev` restarts itself when its memory nears the limit ("approaching the used memory threshold"), part-way through 350 routes; before #696 the probe read that as the app having stopped |
   | The probe sends `{}` as the body of a POST, PUT or PATCH | with no body the route's JSON parse threw before any tenant check ran, so the 500 said nothing about isolation (#749 tracks the 500 itself) |
   | Routes that answer 501 or 204 on purpose are listed, each with a reason, in `tests/security/cross-tenant-expected.json`; a listed route that answers anything else fails as a stale expectation | an unexplained 501 or an empty 2xx stays a failure everywhere else |
   | The probe reads tenant A's seeded rows before and after and fails if any changed; the fixture seeds a group and a forum per tenant | a route can answer 404 and still have written to another tenant's row; the probe only compared answers before |
   | The owned apps get `RESEND_WEBHOOK_SECRET`, `RESEND_INBOUND_WEBHOOK_SECRET` (random, made in the job) and `GMAIL_PUBSUB_AUDIENCE` | without them the webhook routes answer 500 "not configured" instead of refusing the unsigned call |
   | After killing what it started, the launcher fails only if a process group still has a running member, read from `/proc`; it still fails when `/proc` cannot be read | the job container's first process (`tail -f /dev/null`) never collects orphans, so a killed process stays signalable as a zombie; no earlier run had got as far as this check |
   | `STRIPE_CONNECT_ONBOARDING_ENABLED=false` for the owned apps | the Stripe test account in the `isolation-tests` Environment has no Connect, so the tax-form link route answered 500; with the switch off it answers 403 without calling Stripe |
   | The cross-tenant probe refuses to run in the owned runtime without a tenant host suffix | falling back to the platform host would bring back the probe that proves nothing |

   GitLab was not run with any of these changes; only the unit tests cover its path. GitLab's job
   history holds no successful `database_isolation` run (seven failures, the last on 2026-10-13),
   and no row of this last table is specific to a hosted runner. Every row answers a
   failure the GitLab path is expected to hit as well (expected from the code, not observed there);
   the Inngest row is also a safety guard.


## Tests

`ci/github/test-github-port.mjs` (job `github_port_tests`) covers what has no GitLab namesake to
inherit tests from: the change classifier, the comment-author filter in front of the audit gate, and
the event mapping in `env.sh`. It also pins the two workflows that read stored secrets,
`integration.yaml` and `scheduled.yaml` (triggers, default-branch condition, Environments, which
secret reaches which step, the `ATC_SCHEDULED_JOBS` gate, token permissions), and tests the
scheduled-failure reporter against a recorded `gh`. It pins `dev-head-watch.yaml` the same way and runs
its inline script against a recorded `gh` (green, red, no run, green again). It also loads
`test-release.mjs`, `test-risk-triggers.mjs` and `test-acceptance-gate.mjs`; the last runs the acceptance
gate against a recorded API, one case per refusal, and pins its job's token and checkouts. Everything else the jobs run is a `ci/gitlab/*` helper with its own
tests. The publisher (`post-audit-comment.sh`) and the gate script (`verify-audit-markers.sh`) have no
unit test: the sandbox runs above are their only proof.

## Follow-ups

- #664 — stage 2: `e2e_local`, `database_isolation` and the RAG half of `test_database_drift` are
  ported; the main half of the drift check remains (#689).
- #696 — the live cross-tenant probe failed once it reached a tenant; passes in the sandbox (first run on `dev` recorded on the issue), see the
  `database_isolation` entry above.
- #750 — the probe offers a real tenant-A record on four kinds of `[id]` route only.
- #749 — routes answer 500 to an empty or malformed JSON body.
- #751 — database-level tenant agreement for three child tables.
- #752 — smaller route defects found on the way, and a miss in `check:column-readers`.
- #689 — the main app's test database is unreachable; blocks the main half of `test_database_drift`.
- #656 — the protected-ref gate fix ships with the `database_isolation` port.
- #684 — the tool profiles' Debian package pins can vanish from the live repositories; the Postgres
  client now comes from the apt archive, the rest does not.
- #685 — the CI variable `SUPABASE_RAG_TEST_DB_URL` names the shared RAG database. Decided:
  read-only check through a no-privilege login, with a reset guard in `prepare-test-db.sh` and
  `scripts/ci-reset-test-db.ts`.
- #665 — stage 3: part 1 (`release.yaml`: release branch, tag, merge-back check, Inngest sync, RAG
  beta, token-expiry warning) is built; the production deploy is part 2. Until it lands, a
  production release is manual and operator-approved (D-411).
- #666 — stage 4: `scheduled.yaml` is built. Open: the credentials for the three switched-off jobs,
  and how a Dependabot pull request is audited and merged (version updates stay paused until then).
- #667 — after cutover: rename `ci/gitlab/` and retire `.gitlab-ci.yml`, or guard against drift.
  `ci/github/classify.mjs` reads its allowlists from `.gitlab-ci.yml`, so retiring that file moves them.
- #668 — port `scripts/review-rounds.sh` and `scripts/review-metrics.sh`.
- #669 — run the audit gate from a context a pull request cannot edit.
