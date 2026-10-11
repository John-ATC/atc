#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

if [[ $# != 1 || "$1" != typecheck ]]; then
  echo "Usage: ci/gitlab/run-workspace.sh typecheck" >&2
  exit 2
fi

# Leave room for native allocations and the pnpm parent in the 3-GiB job.
export NODE_OPTIONS=--max-old-space-size=2048
exec pnpm --recursive --workspace-concurrency=1 "$1"
