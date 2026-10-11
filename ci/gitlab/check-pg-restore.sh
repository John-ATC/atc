#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

if [[ $# -ne 2 ]] || [[ ! "$1" =~ ^[0-9]+$ ]] || [[ ! -f "$2" ]]; then
  echo "usage: check-pg-restore.sh EXIT_CODE STDERR_FILE" >&2
  exit 2
fi

restore_rc=$1
restore_log=$2
unexpected=$(awk '
  /^pg_restore: error:/ &&
  $0 !~ /foreign key constraint "[^"]*auth_user_id[^"]*fkey"/ &&
  $0 !~ /permission denied to change default privileges/ &&
  $0 !~ /schema "public" already exists/ { count++ }
  END { print count + 0 }
' "$restore_log")
total_err=$(awk '/^pg_restore: error:/ { count++ } END { print count + 0 }' "$restore_log")

fatal=$(awk '/^pg_restore: (fatal:|error: (could not connect|connection to|could not read|could not write|input file|unsupported version))/ { count++ } END { print count + 0 }' "$restore_log")
if (( restore_rc > 1 || unexpected > 0 || fatal > 0 )) ||
   { (( restore_rc == 1 )) && (( total_err == 0 )); } ||
   { (( restore_rc == 0 )) && (( total_err != 0 )); }; then
  echo "ERROR: staging restore contained unexpected failures." >&2
  cat "$restore_log" >&2
  exit 1
fi

echo "Staging restore accepted (rc=${restore_rc}; recognized errors=${total_err})."
