#!/usr/bin/env bash
set -euo pipefail
semgrep_bin=${1:-semgrep}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '%s\n' 'export const value = "safe";' >"$tmp/safe.ts"
printf '%s\n' 'eval(userInput);' >"$tmp/unsafe.ts"
"$semgrep_bin" scan --strict --error --metrics=off --config ci/gitlab/semgrep.yml "$tmp/safe.ts" >/dev/null
if "$semgrep_bin" scan --strict --error --metrics=off --config ci/gitlab/semgrep.yml "$tmp/unsafe.ts" >/dev/null 2>&1; then
  echo "ERROR: Semgrep accepted an eval fixture." >&2
  exit 1
fi
echo "OK: Semgrep passes safe source and rejects an unsafe fixture."
