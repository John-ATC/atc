#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

expected_node_major=24
expected_pnpm=11.1.3

actual_node_major=$(node -p 'process.versions.node.split(".")[0]')
if [[ "$actual_node_major" != "$expected_node_major" ]]; then
  echo "ERROR: ATC CI requires Node ${expected_node_major}.x; runner has $(node --version)." >&2
  exit 1
fi

corepack enable
corepack prepare "pnpm@${expected_pnpm}" --activate
if [[ "$(pnpm --version)" != "$expected_pnpm" ]]; then
  echo "ERROR: ATC CI requires pnpm ${expected_pnpm}; runner resolved $(pnpm --version)." >&2
  exit 1
fi

pnpm config set store-dir "${CI_PROJECT_DIR:-$PWD}/.pnpm-store"
# @harvieux/verify-guard is an optional git dependency on the private ci-infrastructure repo
# (atc#603), optional so Vercel can install without it (#638). A failed fetch here is skipped
# silently and only surfaces as a missing verify-guard binary in `pnpm verify`. Its job-token
# allowlist admits atc. Scoped to that one URL so the token goes nowhere else.
if [[ -n "${CI_JOB_TOKEN:-}" ]]; then
  git config --global url."https://gitlab-ci-token:${CI_JOB_TOKEN}@gitlab.com/harvieux-enterprises-group/ci-infrastructure.git".insteadOf "https://gitlab.com/harvieux-enterprises-group/ci-infrastructure.git"
fi
if [[ "${CI_JOB_NAME:-}" == "e2e_local" ]]; then
  pnpm install --frozen-lockfile --network-concurrency=4 --child-concurrency=1
else
  pnpm install --frozen-lockfile
fi

# Install hooks execute repository-controlled code and can change tracked bytes.
# Rebind every standard job to its expected source again before its check runs.
if [[ "${CI:-}" == "true" || -n "${CI_COMMIT_SHA:-}" ]]; then
  ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
fi
