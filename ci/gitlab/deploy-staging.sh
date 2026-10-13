#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  CI_COMMIT_SHA PROD_DB_URL STAGING_DB_URL TEST_E2E_OWNER_EMAIL \
  TEST_E2E_OWNER_PASSWORD ANTHROPIC_API_KEY_TEST \
  SUPABASE_TEST_URL SUPABASE_TEST_ANON_KEY \
  ATC_SUPABASE_CLI_VERSION ATC_VERCEL_CLI_VERSION \
  VERCEL_TOKEN VERCEL_ORG_ID VERCEL_PROJECT_ID STAGING_HEALTH_URL

for version_var in ATC_SUPABASE_CLI_VERSION ATC_VERCEL_CLI_VERSION; do
  if [[ ! "${!version_var}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "ERROR: $version_var must be an exact version." >&2
    exit 1
  fi
done
if [[ "$(pg_dump --version)" != *' 17.'* ]]; then
  echo "ERROR: the owned runner must provide PostgreSQL client 17." >&2
  exit 1
fi


ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pg_dump "$PROD_DB_URL" --schema=public --no-owner --format=custom --file=prod_dump.pgdump
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -c \
  "SELECT pg_terminate_backend(sa.pid) FROM pg_stat_activity sa JOIN pg_roles r ON r.rolname = sa.usename WHERE sa.datname = current_database() AND sa.pid <> pg_backend_pid() AND sa.backend_type = 'client backend' AND NOT r.rolsuper;"
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -c 'DROP SCHEMA IF EXISTS public CASCADE;'

set +e
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pg_restore --no-owner --dbname="$STAGING_DB_URL" prod_dump.pgdump 2>restore_err.log
restore_rc=$?
set -e
ci/gitlab/check-pg-restore.sh "$restore_rc" restore_err.log

ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
PGOPTIONS="-c e2e_email.val=${TEST_E2E_OWNER_EMAIL}" \
  psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f scripts/staging-fixups.sql
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f scripts/restore-staging-policies.sql
psql "$PROD_DB_URL" -v ON_ERROR_STOP=1 -tA -o realtime-publication-restore.sql -c "
  SELECT COALESCE(string_agg(
    format(
      'DO \$do\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname=''supabase_realtime'' AND schemaname=''public'' AND tablename=%L) THEN ALTER PUBLICATION supabase_realtime ADD TABLE public.%I; END IF; END \$do\$;',
      tablename, tablename
    ), E'\\n'), '')
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime' AND schemaname = 'public';
"
if [[ -s realtime-publication-restore.sql ]]; then
  ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
  set +e
  psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f realtime-publication-restore.sql 2>realtime_err.log
  realtime_rc=$?
  set -e
  if [[ "$realtime_rc" -ne 0 ]]; then
    if grep -qiE 'must be owner|permission denied' realtime_err.log; then
      echo "WARNING: staging realtime publication requires a Supabase owner repair." >&2
    else
      cat realtime_err.log >&2
      exit 1
    fi
  fi
fi

(
  cd apps/main
  pnpm dlx "supabase@${ATC_SUPABASE_CLI_VERSION}" db push --include-all --db-url "$STAGING_DB_URL"
)
pnpm tsx scripts/check-schema-drift.ts --target=main --db-url "$STAGING_DB_URL"

export DB_URL="$STAGING_DB_URL"
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pnpm dlx "vercel@${ATC_VERCEL_CLI_VERSION}" pull --environment=preview --yes --token="$VERCEL_TOKEN"
pnpm dlx "vercel@${ATC_VERCEL_CLI_VERSION}" build --token="$VERCEL_TOKEN"
pnpm dlx "vercel@${ATC_VERCEL_CLI_VERSION}" deploy \
  --prebuilt --target=preview --token="$VERCEL_TOKEN" \
  --meta gitlabDeployment=1 \
  --meta gitlabCommitRef="${CI_COMMIT_REF_NAME:-release}" \
  --meta gitlabCommitSha="$CI_COMMIT_SHA"

pnpm exec playwright install chromium --with-deps

BASE_URL=${STAGING_HEALTH_URL%/api/health} \
ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY_TEST" \
NEXT_PUBLIC_SUPABASE_URL="$SUPABASE_TEST_URL" \
NEXT_PUBLIC_SUPABASE_ANON_KEY="$SUPABASE_TEST_ANON_KEY" \
pnpm exec playwright test

sleep 20
bash scripts/check-production-version.sh "$STAGING_HEALTH_URL" "$CI_COMMIT_SHA" main
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
mkdir -p ci-receipts
printf '%s\n' "$CI_COMMIT_SHA" > ci-receipts/staging.sha
