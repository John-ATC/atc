#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
test "$(gitleaks version)" = 8.24.3
node ci/gitlab/verify-gitleaks-exceptions.mjs
# Commit-qualified fingerprints never exempt a new credential in the same path.
exec gitleaks git --config=ci/gitlab/gitleaks.toml \
  --gitleaks-ignore-path=ci/gitlab/gitleaks-history.ignore --redact --no-banner .
