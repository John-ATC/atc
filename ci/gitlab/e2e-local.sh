#!/usr/bin/env bash
set -euo pipefail

ci/gitlab/require-vars.sh CI_JOB_ID CI_COMMIT_SHA ATC_PGVECTOR_IMAGE POSTGREST_SHA256
if [[ "$ATC_PGVECTOR_IMAGE" != *@sha256:* ]]; then
  echo "ERROR: ATC_PGVECTOR_IMAGE must use an immutable sha256 digest." >&2
  exit 1
fi
if [[ ! "$POSTGREST_SHA256" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "ERROR: POSTGREST_SHA256 must be the reviewed v14.12 archive checksum." >&2
  exit 1
fi

container="atc-e2e-${CI_JOB_ID}"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

ci/gitlab/wait-docker-api.sh

docker run --detach --rm --name "$container" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_DB=postgres \
  -p 5432:5432 \
  "$ATC_PGVECTOR_IMAGE"

for _ in {1..60}; do
  if docker exec "$container" pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$container" pg_isready -U postgres

export PGHOST=docker PGPORT=5432 PGUSER=postgres
export PGRST_DB_URI=postgresql://postgres:postgres@docker:5432/atc_main_test
export SUPABASE_DB_URL="$PGRST_DB_URI"

mkdir -p .ci-bin
curl --fail --location \
  https://github.com/PostgREST/postgrest/releases/download/v14.12/postgrest-v14.12-linux-static-x86-64.tar.xz \
  --output .ci-bin/postgrest.tar.xz
printf '%s  %s\n' "$POSTGREST_SHA256" .ci-bin/postgrest.tar.xz | sha256sum --check --strict
tar -xJf .ci-bin/postgrest.tar.xz -C .ci-bin
mv .ci-bin/postgrest .ci-bin/postgrest-amd64
case "$(uname -m)" in
  x86_64|amd64)
    cat >.ci-bin/postgrest <<EOF
#!/usr/bin/env bash
exec "$PWD/.ci-bin/postgrest-amd64" "\$@"
EOF
    ;;
  aarch64|arm64)
    command -v qemu-x86_64 >/dev/null
    cat >.ci-bin/postgrest <<EOF
#!/usr/bin/env bash
exec qemu-x86_64 "$PWD/.ci-bin/postgrest-amd64" "\$@"
EOF
    ;;
  *) echo "ERROR: unsupported runner architecture: $(uname -m)" >&2; exit 1 ;;
esac
chmod +x .ci-bin/postgrest .ci-bin/postgrest-amd64
export PATH="$PWD/.ci-bin:$PATH"
postgrest --version

pnpm tsx scripts/print-test-jwts.ts > .ci-bin/test-jwts.env
set -a
# Generated env file is validated by the owning script.
# shellcheck disable=SC1091
source .ci-bin/test-jwts.env
set +a

pnpm exec playwright install chromium --with-deps
createdb atc_main_test
createdb atc_rag_test
psql -d atc_rag_test -c 'CREATE EXTENSION IF NOT EXISTS vector;'
psql -d atc_main_test -f scripts/local-pg-bootstrap.sql
psql -d atc_rag_test -f scripts/local-pg-bootstrap.sql
for migration in apps/main/supabase/migrations/*.sql; do
  psql -v ON_ERROR_STOP=1 -d atc_main_test -f "$migration"
done
for migration in apps/rag/supabase/migrations/*.sql; do
  psql -v ON_ERROR_STOP=1 -d atc_rag_test -f "$migration"
done
psql -v ON_ERROR_STOP=1 -d atc_main_test -f scripts/local-pg-grants.sql
pnpm tsx scripts/seed-tier2-test.ts
pnpm rls:coverage
pnpm check:tenant-scoped-columns
ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
pnpm exec playwright test
