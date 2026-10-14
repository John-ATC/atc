#!/usr/bin/env bash
set -euo pipefail

branch=${CI_COMMIT_BRANCH:-}
default_branch=${CI_DEFAULT_BRANCH:-}
mode=${1:-push}
if [[ "${CI_COMMIT_REF_PROTECTED:-}" != "true" || -z "$default_branch" ]]; then
  echo "ERROR: secret-bearing integration jobs require a protected ref." >&2
  exit 1
fi
if [[ "$mode" == "nightly" ]]; then
  if [[ "${CI_PIPELINE_SOURCE:-}" != "schedule" || "${ATC_SCHEDULE_KIND:-}" != "nightly" || "$branch" != "$default_branch" ]]; then
    echo "ERROR: nightly credentials require a protected default-branch nightly schedule." >&2
    exit 1
  fi
elif [[ "$mode" == "push" ]]; then
  if [[ "${CI_PIPELINE_SOURCE:-}" != "push" || ( "$branch" != "$default_branch" && ! "$branch" =~ ^release/[0-9]+\.[0-9]+\.[0-9]+$ ) ]]; then
    echo "ERROR: secret-bearing integration jobs require a protected default or release push." >&2
    exit 1
  fi
else
  echo "ERROR: unsupported protected integration gate mode." >&2
  exit 1
fi
