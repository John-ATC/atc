# scripts/ entry-point census (#623, remainder of #563)

Every `scripts/**/*.{ts,mjs}` file (82 at the time of writing), with its callers and a classification.
A completeness test (`tests/unit/scripts/main-guard-alias.test.ts`, "census document") fails when a script is added
or removed without a row here.

Callers: `pkg:` = a package.json script, `ci:` = .gitlab-ci.yml / .github/workflows / ci/gitlab / ci/github file naming the path,
`imports:` = another script importing it. Tests and docs that merely mention a script are not callers.

Classification key: **guarded** = spells `if (isMainModule(import.meta.url)) {` (see is-main-module.mjs); **UNGUARDED** = runs its
body whenever the module is loaded.

## Decisions

- **Unguarded, package.json-invoked scripts (21 at #623 filing).** Seventeen have a top-level `main()` and several were imported by unit
  tests, so importing them ran the whole check as a side effect (the opposite failure direction from the alias skip #563 fixed). Sixteen
  of those now carry the guard (guarded count 36 -> 52, `toBe(52)` in main-guard-alias.test.ts). Five stay unguarded:
  `db-reset.ts` and `ci-reset-test-db.ts` (a unit test executes their source as a script and needs main() to run on load);
  `check-auth-error-adoption.mjs` / `check-page-service-role.mjs` (top-level statement bodies that nothing imports, so there is no
  run-on-import failure to fix); and `check-policy-snapshot.ts` (guard wanted, but the file is byte-pinned in the CI pipeline
  contract, so guarding it needs a reviewed contract refresh, tracked as a follow-up). Reasons are repeated in the table.
- **Guarded scripts with no literal package.json/.gitlab-ci.yml caller (6 at #623 filing).** Each is classified in the table: two are
  invoked indirectly through ci/gitlab helpers, four are operator-run tools.
- **Other unguarded, uncalled scripts** are classified in the table too. `ci-decide-tests.mjs` is legacy (only the suspended-host
  workflow used it); deleting it is a separate decision.

## Table

| Script | Classification | Callers | Note |
|---|---|---|---|
| `scripts/authenticated-execute-grants.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run (docs/runbooks/migrations.md); no importer. |
| `scripts/check-action-runtimes.mjs` | CLI entry point (guarded) | pkg:check:action-runtimes |  |
| `scripts/check-admin-route-auth.ts` | CLI entry point (guarded) | pkg:check:admin-auth |  |
| `scripts/check-ai-purpose-constraint.ts` | CLI entry point (guarded) | pkg:check:ai-purpose |  |
| `scripts/check-ambiguous-embeds.ts` | CLI entry point (guarded) | pkg:check:ambiguous-embeds |  |
| `scripts/check-app-router-boundaries.ts` | CLI entry point (guarded) | pkg:check:app-router-boundaries |  |
| `scripts/check-auth-error-adoption.mjs` | CLI entry point (UNGUARDED) | pkg:check:auth-error | UNGUARDED BY DECISION: body is top-level statements with process.exit, not a main(); pure CLI, nothing imports it, so run-on-import cannot occur. Wrapping it is churn with no failure mode to fix. |
| `scripts/check-client-data-leak.ts` | CLI entry point (guarded) | pkg:check:client-data-leak |  |
| `scripts/check-column-readers.ts` | CLI entry point (guarded) | pkg:check:column-readers |  |
| `scripts/check-critical-rag-db.ts` | CLI entry point (guarded) | ci:ci/gitlab/database-isolation.sh<br>ci:ci/gitlab/nightly-tests.sh<br>ci:ci/gitlab/pipeline-contract.json<br>ci:ci/gitlab/refresh-contract.rb<br>ci:ci/gitlab/test-provider-parity-pnpm.sh<br>ci:ci/gitlab/test-provider-parity.mjs | Invoked indirectly: ci/gitlab/database-isolation.sh, nightly-tests.sh, test-provider-parity*.{mjs,sh} run it; the unit_tests job also runs its test. |
| `scripts/check-d091-anti-patterns.ts` | CLI entry point (guarded) | pkg:check:d091<br>imports:check-job-service-role-tenant.ts |  |
| `scripts/check-debug-routes.ts` | CLI entry point (guarded) | pkg:check:debug-routes |  |
| `scripts/check-dependency-ignores.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run; documented in docs/runbooks/dependency-ignore-watch.md (legacy workflow used it). |
| `scripts/check-dropped-column-readers.ts` | CLI entry point (guarded) | pkg:check:dropped-columns |  |
| `scripts/check-dynamic-rendering.ts` | CLI entry point (guarded) | pkg:check:dynamic-rendering |  |
| `scripts/check-env-schema-completeness.ts` | CLI entry point (guarded) | pkg:check:env-schema |  |
| `scripts/check-error-message-egress.ts` | CLI entry point (guarded) | pkg:check:error-egress |  |
| `scripts/check-extension-manifest.ts` | CLI entry point (guarded) | pkg:check:extension-manifest |  |
| `scripts/check-fetch-waterfalls.ts` | CLI entry point (guarded) | pkg:check:fetch-waterfalls |  |
| `scripts/check-help-screenshots.ts` | CLI entry point (guarded) | pkg:check:help-screenshots<br>ci:ci/gitlab/test-docs-only-classification.mjs |  |
| `scripts/check-inmemory-rate-limit.ts` | CLI entry point (guarded) | pkg:check:rate-limit-store |  |
| `scripts/check-job-service-role-tenant.ts` | CLI entry point (guarded) | pkg:check:job-service-role-tenant |  |
| `scripts/check-ledger-objects.ts` | CLI entry point (guarded) | pkg:check:ledger-objects<br>pkg:check:ledger-objects:main<br>pkg:check:ledger-objects:rag<br>imports:check-mocked-tenant-tests.ts |  |
| `scripts/check-lifecycle-scripts.ts` | CLI entry point (guarded) | pkg:check:lifecycle-scripts |  |
| `scripts/check-memory-decision-collision.ts` | CLI entry point (guarded) | pkg:check:memory-decision-collision<br>ci:.gitlab-ci.yml<br>ci:.github/workflows/verify.yaml<br>ci:ci/gitlab/pipeline-contract.json |  |
| `scripts/check-migration-collision.ts` | CLI entry point (guarded) | pkg:check:migration-collision<br>ci:ci/gitlab/pipeline-contract.json |  |
| `scripts/check-migration-ledger.ts` | CLI entry point (guarded) | ci:ci/gitlab/pipeline-contract.json<br>ci:ci/gitlab/prepare-test-db.sh | Invoked indirectly: ci/gitlab/prepare-test-db.sh (and test-comparison-base.mjs/test-provider-parity.mjs fixtures). |
| `scripts/check-mocked-tenant-tests.ts` | CLI entry point (guarded) | pkg:check:mocked-tenant-tests |  |
| `scripts/check-models-live.ts` | CLI entry point (UNGUARDED) | ci:ci/gitlab/deploy-production.sh | CLI called from ci/gitlab/deploy-production.sh (not guarded; top-level run, nothing imports it). |
| `scripts/check-node-runtime.mjs` | CLI entry point (guarded) | pkg:check:node-runtime |  |
| `scripts/check-page-service-role.mjs` | CLI entry point (UNGUARDED) | pkg:check:page-service-role | UNGUARDED BY DECISION: same as check-auth-error-adoption.mjs. |
| `scripts/check-permission-matrix.ts` | CLI entry point (guarded) | pkg:check:permission-matrix |  |
| `scripts/check-pii-columns.mjs` | CLI entry point (guarded) | pkg:check:pii-columns |  |
| `scripts/check-policy-snapshot.ts` | CLI entry point (guarded) | pkg:check:policy-snapshot<br>ci:ci/gitlab/pipeline-contract.json | UNGUARDED, guard wanted but deferred: byte-pinned in the CI pipeline contract, so guarding it needs a reviewed contract refresh (follow-up). A unit test imports it, so it runs main() on import today. |
| `scripts/check-rls-policy-semantics.ts` | CLI entry point (guarded) | pkg:check:rls-policy-semantics |  |
| `scripts/check-schema-drift.ts` | CLI entry point (guarded) | pkg:check:schema-drift<br>pkg:check:schema-drift:main<br>pkg:check:schema-drift:rag<br>ci:ci/gitlab/deploy-production.sh<br>ci:ci/gitlab/deploy-staging.sh |  |
| `scripts/check-serial-await-in-loop.ts` | CLI entry point (guarded) | pkg:check:serial-await |  |
| `scripts/check-server-only.ts` | CLI entry point (guarded) | pkg:check:server-only |  |
| `scripts/check-supabase-advisors.ts` | CLI entry point (guarded) | pkg:check:supabase-advisors<br>ci:.gitlab-ci.yml<br>ci:ci/gitlab/pipeline-contract.json |  |
| `scripts/check-tenant-scoped-columns.ts` | CLI entry point (guarded) | pkg:check:tenant-scoped-columns |  |
| `scripts/check-unbounded-select.ts` | CLI entry point (guarded) | pkg:check:unbounded-select |  |
| `scripts/check-url-validator.ts` | CLI entry point (guarded) | pkg:check:url-validator |  |
| `scripts/check-webhook-replay.ts` | CLI entry point (guarded) | pkg:check:webhook-replay |  |
| `scripts/ci-decide-tests.mjs` | CLI entry point (UNGUARDED), no automated caller | none | Legacy: only the suspended-host workflow ci/legacy-github-workflows/deploy.yml called it. Candidate for deletion. |
| `scripts/ci-reset-test-db.ts` | CLI entry point (UNGUARDED) | pkg:db:reset:ci | UNGUARDED BY DECISION: same vm-execution test as db-reset.ts. Pure CLI, never imported. |
| `scripts/db-reset.ts` | CLI entry point (UNGUARDED) | pkg:db:reset | UNGUARDED BY DECISION: tests/unit/scripts/reset-schema-privileges.test.ts executes this file's text as a script in a vm and requires main() to run on load. Pure CLI, never imported. |
| `scripts/draft-signature-features.ts` | CLI entry point (guarded), no literal caller | none | Operator-run (one-shot corpus tooling, no automated caller); no importer. |
| `scripts/enumerate-api-routes.ts` | CLI entry point (guarded), no literal caller | none | Operator-run inventory helper; no automated caller. |
| `scripts/eval/ocr-deck-plans/compare-and-report.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run eval harness step; no caller. |
| `scripts/eval/ocr-deck-plans/run-haiku-vision.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run eval harness step; no caller. |
| `scripts/eval/ocr-deck-plans/select-sample.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run eval harness step; no caller. |
| `scripts/funes-memory.ts` | CLI entry point (guarded), no literal caller | none | Operator/agent-run memory CLI; referenced only by the runtime-markdown-readers baseline, never by CI. |
| `scripts/grants-snapshot-diff.ts` | CLI entry point (guarded) | pkg:grants:check<br>pkg:grants:check:main<br>pkg:grants:check:rag |  |
| `scripts/grants-snapshot.ts` | CLI entry point (guarded) | pkg:grants:snapshot:main<br>pkg:grants:snapshot:rag<br>imports:grants-snapshot-diff.ts |  |
| `scripts/help-screenshots/capture.ts` | CLI entry point (guarded) | pkg:help:screenshots |  |
| `scripts/help-screenshots/manifest.ts` | import-only module | imports:check-help-screenshots.ts<br>imports:help-screenshots/capture.ts |  |
| `scripts/help-screenshots/render-guard.ts` | import-only module | imports:help-screenshots/capture.ts |  |
| `scripts/lib/ci-comparison-base.ts` | import-only module | ci:.gitlab-ci.yml<br>ci:ci/gitlab/pipeline-contract.json<br>ci:ci/gitlab/test-git-metadata.mjs<br>imports:check-memory-decision-collision.ts<br>imports:check-migration-collision.ts<br>imports:check-migration-ledger.ts<br>imports:check-policy-snapshot.ts | Import-only module (library for CI comparison base). |
| `scripts/lib/ci-path-safe.mjs` | import-only module | imports:ci-decide-tests.mjs |  |
| `scripts/lib/column-readers.ts` | import-only module | imports:check-column-readers.ts |  |
| `scripts/lib/dependency-ignore-watch.ts` | import-only module | imports:check-dependency-ignores.ts |  |
| `scripts/lib/dropped-column-readers.ts` | import-only module | imports:check-dropped-column-readers.ts<br>imports:lib/column-readers.ts |  |
| `scripts/lib/embed-fk-graph.ts` | import-only module | imports:check-ambiguous-embeds.ts |  |
| `scripts/lib/is-main-module.mjs` | import-only module | ci:ci/gitlab/pipeline-contract.json<br>ci:ci/gitlab/test-provider-parity.mjs<br>imports:check-action-runtimes.mjs<br>imports:check-admin-route-auth.ts<br>imports:check-ai-purpose-constraint.ts<br>imports:check-ambiguous-embeds.ts<br>imports:check-app-router-boundaries.ts<br>imports:check-client-data-leak.ts<br>imports:check-column-readers.ts<br>imports:check-critical-rag-db.ts<br>imports:check-d091-anti-patterns.ts<br>imports:check-debug-routes.ts<br>imports:check-dropped-column-readers.ts<br>imports:check-dynamic-rendering.ts<br>imports:check-env-schema-completeness.ts<br>imports:check-error-message-egress.ts<br>imports:check-extension-manifest.ts<br>imports:check-fetch-waterfalls.ts<br>imports:check-help-screenshots.ts<br>imports:check-inmemory-rate-limit.ts<br>imports:check-job-service-role-tenant.ts<br>imports:check-ledger-objects.ts<br>imports:check-lifecycle-scripts.ts<br>imports:check-memory-decision-collision.ts<br>imports:check-migration-collision.ts<br>imports:check-migration-ledger.ts<br>imports:check-mocked-tenant-tests.ts<br>imports:check-node-runtime.mjs<br>imports:check-permission-matrix.ts<br>imports:check-pii-columns.mjs<br>imports:check-policy-snapshot.ts<br>imports:check-rls-policy-semantics.ts<br>imports:check-schema-drift.ts<br>imports:check-serial-await-in-loop.ts<br>imports:check-server-only.ts<br>imports:check-supabase-advisors.ts<br>imports:check-tenant-scoped-columns.ts<br>imports:check-unbounded-select.ts<br>imports:check-url-validator.ts<br>imports:check-webhook-replay.ts<br>imports:draft-signature-features.ts<br>imports:enumerate-api-routes.ts<br>imports:funes-memory.ts<br>imports:grants-snapshot-diff.ts<br>imports:grants-snapshot.ts<br>imports:help-screenshots/capture.ts<br>imports:lint-migrations.ts<br>imports:load-fixtures.ts<br>imports:parse-nightly-failures.mjs<br>imports:record-contracts.ts<br>imports:rls-coverage-check.ts<br>imports:rls-snapshot-diff.ts<br>imports:rls-snapshot.ts<br>imports:scan-next-bundle-secrets.ts<br>imports:slop-check.ts | Import-only module: the shared entry-point helper itself. |
| `scripts/lib/psql-invocation.ts` | import-only module | imports:db-reset.ts |  |
| `scripts/lib/redact-secrets.ts` | import-only module | imports:check-ledger-objects.ts<br>imports:check-migration-ledger.ts<br>imports:check-schema-drift.ts<br>imports:check-supabase-advisors.ts<br>imports:check-tenant-scoped-columns.ts<br>imports:ci-reset-test-db.ts<br>imports:db-reset.ts<br>imports:eval/ocr-deck-plans/compare-and-report.ts<br>imports:eval/ocr-deck-plans/select-sample.ts<br>imports:help-screenshots/capture.ts<br>imports:load-fixtures.ts<br>imports:record-contracts.ts<br>imports:rls-coverage-check.ts<br>imports:seed-stripe-price-map.ts<br>imports:seed-tier2-test.ts |  |
| `scripts/lib/stripe-form-encode.ts` | import-only module | imports:record-contracts.ts |  |
| `scripts/lib/substitute-placeholders.ts` | import-only module | imports:record-contracts.ts |  |
| `scripts/lint-migrations.ts` | CLI entry point (guarded) | pkg:lint:migrations |  |
| `scripts/load-fixtures.ts` | CLI entry point (guarded) | pkg:fixtures:load<br>pkg:fixtures:dry-run |  |
| `scripts/local-supabase-proxy.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run local dev helper; no caller. |
| `scripts/page-service-role-allowlist.mjs` | import-only module | imports:check-page-service-role.mjs |  |
| `scripts/parse-nightly-failures.mjs` | CLI entry point (guarded), no literal caller | none | Operator-run nightly triage helper; the only repo reference is a gitleaks exception entry. |
| `scripts/print-test-jwts.ts` | CLI entry point (UNGUARDED) | ci:ci/gitlab/e2e-local.sh<br>ci:ci/gitlab/test-e2e-github-key.mjs | CLI called from ci/gitlab/e2e-local.sh (top-level run, nothing imports it). |
| `scripts/record-contracts.ts` | CLI entry point (guarded) | pkg:contracts:record<br>ci:.gitlab-ci.yml<br>ci:ci/gitlab/pipeline-contract.json<br>ci:ci/gitlab/refresh-contract.rb |  |
| `scripts/rls-coverage-check.ts` | CLI entry point (guarded) | pkg:rls:coverage |  |
| `scripts/rls-snapshot-diff.ts` | CLI entry point (guarded) | pkg:rls:check<br>pkg:rls:check:main<br>pkg:rls:check:rag |  |
| `scripts/rls-snapshot.ts` | CLI entry point (guarded) | pkg:rls:snapshot:main<br>pkg:rls:snapshot:rag<br>imports:rls-snapshot-diff.ts |  |
| `scripts/scan-next-bundle-secrets.ts` | CLI entry point (guarded) | pkg:scan:bundle-secrets |  |
| `scripts/seed-stripe-price-map.ts` | CLI entry point (UNGUARDED), no automated caller | none | Operator-run seed (referenced by migration comments and price-id-map.ts). |
| `scripts/seed-tier2-test.ts` | CLI entry point (UNGUARDED) | ci:ci/gitlab/e2e-local.sh<br>ci:ci/gitlab/nightly-tests.sh<br>ci:ci/gitlab/pipeline-contract.json<br>ci:ci/gitlab/refresh-contract.rb<br>ci:ci/gitlab/test-e2e-github-key.mjs<br>ci:ci/gitlab/test-provider-parity-pnpm.sh<br>ci:ci/gitlab/test-provider-parity.mjs | CLI called from ci/gitlab e2e/nightly helpers (top-level run, nothing imports it). |
| `scripts/slop-check.ts` | CLI entry point (guarded) | pkg:slop-check |  |
