#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-protected-integration-ref.sh"
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

# Keep the decoded PEM out of shell traces and propagate parser failure.
set +xv
node ci/gitlab/runtime-evidence.mjs init
container=""
docker_config=""
exit_signal=""
cleanup() {
  local result=$? failed=0 owner volumes volume remaining
  trap - EXIT
  set +e
  ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA" || failed=1
  node ci/gitlab/runtime-evidence.mjs finish "$result" "$exit_signal" "$container" || failed=1
  if [[ -n "$container" ]]; then
    node ci/gitlab/owned-resource-bounds.mjs e2e final || {
      failed=1
      node ci/gitlab/runtime-evidence.mjs resource-failure || true
    }
  fi
  if [[ -n "$container" ]]; then
    owner=$(docker inspect --format '{{index .Config.Labels "atc.e2e"}}' "$container" 2>/dev/null)
    if [[ "$owner" == "$container" ]]; then
      volumes=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}' "$container" 2>/dev/null) || failed=1
      docker rm -f --volumes "$container" >/dev/null 2>&1 || failed=1
      # Image-declared anonymous volumes can outlive a successful container removal.
      while IFS= read -r volume; do
        [[ -z "$volume" ]] && continue
        if [[ ! "$volume" =~ ^[0-9a-f]{64}$ ]]; then failed=1; continue; fi
        remaining=$(docker volume ls --quiet --filter "name=^${volume}$" 2>/dev/null) || failed=1
        [[ -z "$remaining" ]] || failed=1
      done <<< "$volumes"
    elif [[ -n "$(docker ps --all --quiet --filter "name=^/${container}$" 2>/dev/null)" || $? != 0 ]]; then
      failed=1
    fi
  fi
  if [[ -n "$docker_config" ]]; then rm -rf -- "$docker_config" || failed=1; fi
  node ci/gitlab/runtime-evidence.mjs cleaned "$failed" || failed=1
  if ((result != 0)); then exit "$result"; fi
  exit "$failed"
}
trap cleanup EXIT
trap 'exit_signal=SIGINT; exit 130' INT
trap 'exit_signal=SIGTERM; exit 143' TERM
GITHUB_APP_PRIVATE_KEY="$(node ci/gitlab/e2e-github-key.mjs)"
export GITHUB_APP_PRIVATE_KEY
unset ATC_E2E_GITHUB_APP_PRIVATE_KEY_B64

ci/gitlab/require-vars.sh CI_JOB_ID CI_COMMIT_SHA ATC_PGVECTOR_IMAGE POSTGREST_SHA256
if [[ "$ATC_PGVECTOR_IMAGE" != *@sha256:* ]]; then
  echo "ERROR: ATC_PGVECTOR_IMAGE must use an immutable sha256 digest." >&2
  exit 1
fi
if [[ ! "$POSTGREST_SHA256" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "ERROR: POSTGREST_SHA256 must be the reviewed v14.12 archive checksum." >&2
  exit 1
fi

for alias in DOCKER_CONTEXT DOCKER_CONFIG DOCKER_CERT_PATH DOCKER_TLS_VERIFY DOCKER_AUTH_CONFIG DOCKER_API_VERSION; do
  if [[ -v "$alias" ]]; then
    echo "ERROR: local E2E requires its private Docker client configuration." >&2
    exit 1
  fi
done
if [[ "${DOCKER_HOST:-tcp://docker:2375}" != "tcp://docker:2375" || -n "${DOCKER_TLS_CERTDIR:-}" ]]; then
  echo "ERROR: local E2E requires the isolated rootless service endpoint." >&2
  exit 1
fi
docker_config=$(mktemp -d "${TMPDIR:-/tmp}/atc-e2e-docker.XXXXXXXX")
chmod 700 "$docker_config"
export DOCKER_HOST=tcp://docker:2375 DOCKER_TLS_CERTDIR="" DOCKER_CONFIG="$docker_config"
container="atc-e2e-${CI_JOB_ID}-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(6).toString("hex"))')"
export ATC_E2E_RESOURCE_RUN="$container"
node ci/gitlab/runtime-evidence.mjs begin docker-api
ci/gitlab/wait-docker-api.sh

node ci/gitlab/runtime-evidence.mjs begin postgres-create
docker run --detach --name "$container" --label "atc.e2e=$container" --label "atc.owned-isolation=$container" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_DB=postgres \
  -p 5432:5432 \
  "$ATC_PGVECTOR_IMAGE"

node ci/gitlab/runtime-evidence.mjs begin postgres-readiness
for _ in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$container" pg_isready -h 127.0.0.1 -p 5432 -U postgres
node ci/gitlab/runtime-evidence.mjs begin resource-baseline
node ci/gitlab/owned-resource-bounds.mjs e2e baseline

export PGHOST=docker PGPORT=5432 PGUSER=postgres
export PGRST_DB_URI=postgresql://postgres:postgres@docker:5432/atc_main_test
export SUPABASE_DB_URL="$PGRST_DB_URI"

node ci/gitlab/runtime-evidence.mjs begin postgrest
ci/gitlab/prepare-postgrest.sh
export PATH="$PWD/.ci-bin:$PATH"

node ci/gitlab/runtime-evidence.mjs begin jwt-generation
pnpm tsx scripts/print-test-jwts.ts > .ci-bin/test-jwts.env
set -a
# Generated env file is validated by the owning script.
# shellcheck disable=SC1091
source .ci-bin/test-jwts.env
set +a

node ci/gitlab/runtime-evidence.mjs begin chromium
pnpm exec playwright install chromium --with-deps
node ci/gitlab/runtime-evidence.mjs begin create-main
createdb atc_main_test
node ci/gitlab/runtime-evidence.mjs begin create-rag
createdb atc_rag_test
node ci/gitlab/runtime-evidence.mjs begin vector
psql -d atc_rag_test -c 'CREATE EXTENSION IF NOT EXISTS vector;'
node ci/gitlab/runtime-evidence.mjs begin bootstrap-main
psql -d atc_main_test -f scripts/local-pg-bootstrap.sql
node ci/gitlab/runtime-evidence.mjs begin bootstrap-rag
psql -d atc_rag_test -f scripts/local-pg-bootstrap.sql
node ci/gitlab/runtime-evidence.mjs begin migrate-main
for migration in apps/main/supabase/migrations/*.sql; do
  psql -v ON_ERROR_STOP=1 -d atc_main_test -f "$migration"
done
node ci/gitlab/runtime-evidence.mjs begin migrate-rag
for migration in apps/rag/supabase/migrations/*.sql; do
  psql -v ON_ERROR_STOP=1 -d atc_rag_test -f "$migration"
done
node ci/gitlab/runtime-evidence.mjs begin grants
psql -v ON_ERROR_STOP=1 -d atc_main_test -f scripts/local-pg-grants.sql
node ci/gitlab/runtime-evidence.mjs begin seed
pnpm tsx scripts/seed-tier2-test.ts
node ci/gitlab/runtime-evidence.mjs begin rls-coverage
pnpm rls:coverage
node ci/gitlab/runtime-evidence.mjs begin tenant-columns
pnpm check:tenant-scoped-columns
node ci/gitlab/runtime-evidence.mjs begin revision
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"
node ci/gitlab/runtime-evidence.mjs begin playwright
pnpm exec playwright test
