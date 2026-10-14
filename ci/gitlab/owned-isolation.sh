#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
if (( $# != 0 )); then
  echo "ERROR: owned isolation accepts no command overrides." >&2
  exit 2
fi
exec node "$(dirname "${BASH_SOURCE[0]}")/owned-isolation.mjs"
