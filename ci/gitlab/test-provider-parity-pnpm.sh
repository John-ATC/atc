#!/usr/bin/env bash
# Fixture `pnpm` for test-provider-parity.mjs. It is bash, not Node, on purpose: the orchestration
# under test spawns pnpm dozens of times per scenario, and a Node cold start per call is what pushed
# that suite past its ceiling on a loaded host (#586). Every call is traced as one JSON row.
set -euo pipefail
quote() { local s=$1; s=${s//\\/\\\\}; QUOTED="\"${s//\"/\\\"}\""; }

args=""
for arg in "$@"; do quote "$arg"; args+="${args:+,}$QUOTED"; done
quote "$PWD"; row="{\"args\":[$args],\"cwd\":$QUOTED"
if [[ ${RESET_TARGET_DB_URL+x} ]]; then quote "$RESET_TARGET_DB_URL"; row+=",\"resetTarget\":$QUOTED"; fi
if [[ ${CONFIRM_TEST_DB_RESET+x} ]]; then quote "$CONFIRM_TEST_DB_RESET"; row+=",\"confirmation\":$QUOTED"; fi
printf '%s}\n' "$row" >> "$TRACE_FILE"

if [[ ${1-} == tsx && ${2-} == scripts/check-critical-rag-db.ts ]]; then
  [[ ${PREFLIGHT_MUTATION-} != empty ]] || exit 0
  "$REAL_NODE" --import "$REAL_TSX_LOADER" "${@:2}"
  if [[ ${PREFLIGHT_MUTATION-} == false ]]; then printf 'run_main_rls=true\nrun_rag_scope=false\n' > "$CRITICAL_DB_OUTPUT"; fi
  if [[ ${PREFLIGHT_MUTATION-} == duplicate ]]; then printf 'run_rag_scope=true\n' >> "$CRITICAL_DB_OUTPUT"; fi
elif [[ ${1-} == tsx && ${2-} == scripts/seed-tier2-test.ts && ${SEED_FAILURE-} == true ]]; then
  exit 37
fi
if [[ -n ${FAIL_MATCH-} && "$*" == *"$FAIL_MATCH"* ]]; then exit 29; fi
exit 0
