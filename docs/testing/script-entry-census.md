# scripts/ entry-point census (#623, remainder of #563)

Every `scripts/**/*.{ts,mjs}` file (82 at the time of writing), with its callers and a classification, is recorded in
`tests/unit/scripts/script-entry-census.json` (the table lives there, not here, because a test that reads a Markdown document
is not run by a doc-only merge request: `ci/gitlab/test-docs-only-classification.mjs`). Two tests in
`tests/unit/scripts/main-guard-alias.test.ts` ("census") fail when a script is added or removed without a row, and when a row's
guarded/UNGUARDED classification disagrees with the file. This document holds the decisions only; nothing reads it.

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
  contract, so guarding it needs a reviewed contract refresh, tracked as a follow-up). Reasons are in each row's `note` in the JSON.
- **Guarded scripts with no literal package.json/.gitlab-ci.yml caller (6 at #623 filing).** Each is classified in the JSON: two are
  invoked indirectly through ci/gitlab helpers, four are operator-run tools.
- **Other unguarded, uncalled scripts** are classified in the JSON too. `ci-decide-tests.mjs` is legacy (only the suspended-host
  workflow used it); deleting it is a separate decision.
