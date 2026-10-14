#!/usr/bin/env bash
set -euo pipefail
semgrep_bin=${1:-semgrep}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '%s\n' 'export const value = "safe";' >"$tmp/safe.ts"
printf '%s\n' 'eval(userInput);' >"$tmp/unsafe.ts"
"$semgrep_bin" scan --strict --error --metrics=off --config ci/gitlab/semgrep.yml "$tmp/safe.ts" >/dev/null
set +e
"$semgrep_bin" scan --strict --error --metrics=off --config ci/gitlab/semgrep.yml \
  --json-output "$tmp/unsafe.json" "$tmp/unsafe.ts" >/dev/null 2>&1
unsafe_rc=$?
set -e
if [[ "$unsafe_rc" != 1 ]]; then
  echo "ERROR: expected a Semgrep finding (exit 1), received $unsafe_rc." >&2
  exit 1
fi
node -e '
  const result=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(result.errors?.length || !result.results?.some(r=>r.check_id.endsWith("atc-no-eval"))) {
    throw new Error("Semgrep did not report the planted eval finding cleanly");
  }
' "$tmp/unsafe.json"
echo "OK: Semgrep passes safe source and rejects an unsafe fixture."
