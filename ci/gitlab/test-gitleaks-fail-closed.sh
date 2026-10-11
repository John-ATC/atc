#!/usr/bin/env bash
set -euo pipefail
gitleaks_bin=${1:-gitleaks}
config="$PWD/ci/gitlab/gitleaks.toml"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" config user.email fixture@example.invalid
git -C "$tmp" config user.name Fixture
printf '%s\n' 'export const message = "safe";' >"$tmp/safe.ts"
git -C "$tmp" add .
git -C "$tmp" commit -qm 'Clean fixture'
"$gitleaks_bin" git --config "$config" --redact --no-banner "$tmp" >/dev/null 2>&1
# Construct a deliberately fake AWS identifier; never use a real credential.
node -e 'console.log(`api_key = "${"AKIA" + "ZYPWLGSDKNTRQFXC"}"`)' >"$tmp/planted.env"
git -C "$tmp" add .
git -C "$tmp" commit -qm 'Planted fixture'
set +e
"$gitleaks_bin" git --config "$config" --redact --no-banner \
  --report-format=json --report-path="$tmp/report.json" "$tmp" >/dev/null 2>&1
unsafe_rc=$?
set -e
if [[ "$unsafe_rc" != 1 ]]; then
  echo "ERROR: expected a gitleaks finding (exit 1), received $unsafe_rc." >&2
  exit 1
fi
node -e '
  const result=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(!result.some(r=>r.RuleID === "aws-access-token" && r.File === "planted.env")) {
    throw new Error("The production gitleaks config missed the planted credential");
  }
' "$tmp/report.json"
echo 'OK: actual gitleaks Git consumer accepts clean history and detects a planted credential.'
