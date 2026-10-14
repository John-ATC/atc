#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

if [[ $# != 1 || ( "$1" != typecheck && "$1" != build ) ]]; then
  echo "Usage: ci/gitlab/run-workspace.sh typecheck|build" >&2
  exit 2
fi

# Reserve memory for native allocations and child processes in each job profile.
export NODE_OPTIONS=--max-old-space-size=2048
exec pnpm --recursive --workspace-concurrency=1 "$1"
