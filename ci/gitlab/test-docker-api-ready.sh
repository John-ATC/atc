#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/docker" <<'SH'
#!/usr/bin/env bash
count=$(cat "$FAKE_DOCKER_COUNT" 2>/dev/null || printf 0)
count=$((count + 1)); printf '%s\n' "$count" >"$FAKE_DOCKER_COUNT"
(( count >= FAKE_DOCKER_READY_AFTER ))
SH
chmod +x "$tmp/docker"
printf 0 >"$tmp/count"
PATH="$tmp:$PATH" FAKE_DOCKER_COUNT="$tmp/count" FAKE_DOCKER_READY_AFTER=3 \
  DOCKER_READY_ATTEMPTS=4 DOCKER_READY_DELAY_SECONDS=0 ci/gitlab/wait-docker-api.sh >/dev/null
[[ "$(cat "$tmp/count")" == 3 ]]
printf 0 >"$tmp/count"
if PATH="$tmp:$PATH" FAKE_DOCKER_COUNT="$tmp/count" FAKE_DOCKER_READY_AFTER=9 \
  DOCKER_READY_ATTEMPTS=3 DOCKER_READY_DELAY_SECONDS=0 ci/gitlab/wait-docker-api.sh >/dev/null 2>&1; then
  echo "ERROR: readiness helper accepted a never-ready Docker API." >&2
  exit 1
fi
[[ "$(cat "$tmp/count")" == 3 ]]
echo "OK: Docker API readiness handles delayed and never-ready services."
