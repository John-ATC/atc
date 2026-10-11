#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

expected=${1:-${CI_COMMIT_SHA:-}}
actual=$(git rev-parse HEAD)

if [[ ! "$expected" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "ERROR: expected revision must be a full 40-character Git SHA." >&2
  exit 1
fi
if [[ "$actual" != "$expected" ]]; then
  echo "ERROR: checkout revision mismatch: expected=$expected actual=$actual" >&2
  exit 1
fi

printf '%s\n' "$actual"
