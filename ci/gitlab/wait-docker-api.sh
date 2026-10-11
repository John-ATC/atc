#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
attempts=${DOCKER_READY_ATTEMPTS:-60}
delay=${DOCKER_READY_DELAY_SECONDS:-1}
if [[ ! "$attempts" =~ ^[1-9][0-9]*$ ]] || [[ ! "$delay" =~ ^[0-9]+$ ]]; then
  echo "ERROR: Docker readiness bounds must be non-negative integers and attempts must be positive." >&2
  exit 2
fi
for ((attempt = 1; attempt <= attempts; attempt++)); do
  if docker info >/dev/null 2>&1; then
    echo "Docker API ready after ${attempt} attempt(s)."
    exit 0
  fi
  (( attempt == attempts )) || sleep "$delay"
done
echo "ERROR: Docker API did not become ready after ${attempts} attempts." >&2
exit 1
