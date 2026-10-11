#!/usr/bin/env bash
set -euo pipefail

missing=()
for name in "$@"; do
  if [[ -z "${!name:-}" ]]; then
    missing+=("$name")
  fi
done

if ((${#missing[@]})); then
  printf 'ERROR: required GitLab CI variable is unset: %s\n' "${missing[@]}" >&2
  exit 1
fi
