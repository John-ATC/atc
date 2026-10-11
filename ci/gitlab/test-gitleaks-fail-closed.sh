#!/usr/bin/env bash
set -euo pipefail
gitleaks_bin=${1:-gitleaks}
config="$PWD/ci/gitlab/gitleaks.toml"
ignore="$PWD/ci/gitlab/gitleaks-history.ignore"
source_root="$PWD"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" config user.email fixture@example.invalid
git -C "$tmp" config user.name Fixture
printf '%s\n' 'export const message = "safe";' >"$tmp/safe.ts"
git -C "$tmp" add .
git -C "$tmp" commit -qm 'Clean fixture'
"$gitleaks_bin" git --config "$config" --gitleaks-ignore-path "$ignore" --redact --no-banner "$tmp" >/dev/null 2>&1
# Construct a deliberately fake AWS identifier; never use a real credential.
mkdir -p "$tmp/apps/main"
node - <<'NODE' >"$tmp/apps/main/.env.example"
console.log(`api_key = "${"AKIA" + "ZYPWLGSDKNTRQFXC"}"`);
console.log("\n".repeat(266));
console.log(`service_api_key = "${["sR7vYNdP", "C24WzLMh", "j9QxBG5K", "n6VtH3Fm"].join("")}"`);
NODE
git -C "$tmp" add .
git -C "$tmp" commit -qm 'Planted fixture'
set +e
"$gitleaks_bin" git --config "$config" --gitleaks-ignore-path "$ignore" --redact --no-banner \
  --report-format=json --report-path="$tmp/report.json" "$tmp" >/dev/null 2>&1
unsafe_rc=$?
set -e
if [[ "$unsafe_rc" != 1 ]]; then
  echo "ERROR: expected a gitleaks finding (exit 1), received $unsafe_rc." >&2
  exit 1
fi
node -e '
  const result=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
  if(!result.some(r=>r.RuleID === "aws-access-token" && r.File === "apps/main/.env.example")) {
    throw new Error("The production gitleaks config missed the planted credential");
  }
  if(!result.some(r=>r.RuleID === "generic-api-key" && r.File === "apps/main/.env.example" && r.StartLine === 269)) {
    throw new Error("A new credential at the exact excepted path, rule, and line was missed");
  }
' "$tmp/report.json"
# Removing one historical exception must expose that exact old finding.
node - "$ignore" "$tmp/missing.ignore" <<'NODE'
const fs = require("node:fs");
const rows = fs.readFileSync(process.argv[2], "utf8").split("\n");
const index = rows.findIndex(line => /^[a-f0-9]{40}:/.test(line));
fs.writeFileSync(process.argv[3], rows.filter((_, i) => i !== index).join("\n"));
fs.writeFileSync(process.argv[3] + ".fingerprint", rows[index]);
NODE
fingerprint=$(cat "$tmp/missing.ignore.fingerprint")
commit=${fingerprint%%:*}
"$gitleaks_bin" git --config "$config" --gitleaks-ignore-path "$ignore" --redact --no-banner \
  --log-opts="$commit^..$commit" "$source_root" >/dev/null 2>&1
set +e
"$gitleaks_bin" git --config "$config" --gitleaks-ignore-path "$tmp/missing.ignore" --redact --no-banner \
  --log-opts="$commit^..$commit" --report-format=json --report-path="$tmp/missing.json" "$source_root" >/dev/null 2>&1
missing_rc=$?
set -e
if [[ "$missing_rc" != 1 ]]; then
  echo "ERROR: removing an old exception must return finding status 1, received $missing_rc." >&2
  exit 1
fi
node - "$tmp/missing.json" "$fingerprint" <<'NODE'
const fs = require("node:fs");
const result = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
if (!result.some(row => row.Fingerprint === process.argv[3])) {
  throw new Error("The missing exception did not expose its exact old finding");
}
NODE
echo 'OK: clean fixture accepted; new credential in an excepted path and missing old exception both rejected.'
