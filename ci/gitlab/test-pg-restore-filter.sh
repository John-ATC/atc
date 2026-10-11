#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
: >"$tmp/clean"
printf '%s\n' 'pg_restore: error: schema "public" already exists' >"$tmp/schema"
printf '%s\n' 'pg_restore: error: permission denied to change default privileges' >"$tmp/priv"
printf '%s\n' 'pg_restore: error: foreign key constraint "booking_auth_user_id_fkey" failed' >"$tmp/fk"
printf '%s\n' 'pg_restore: error: could not create table' >"$tmp/real"
printf '%s\n' 'killed' >"$tmp/killed"
ci/gitlab/check-pg-restore.sh 0 "$tmp/clean" >/dev/null
for tolerated in schema priv fk; do ci/gitlab/check-pg-restore.sh 1 "$tmp/$tolerated" >/dev/null; done
if ci/gitlab/check-pg-restore.sh 1 "$tmp/real" >/dev/null 2>&1; then exit 1; fi
if ci/gitlab/check-pg-restore.sh 137 "$tmp/killed" >/dev/null 2>&1; then exit 1; fi
echo "OK: restore filter accepts clean/tolerated and rejects real/unexplained failures."
