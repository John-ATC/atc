#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

# The runner supplies isolation; tools must exist inside this pinned job image.
job=${1:?usage: install-tools.sh JOB_NAME}
for tool in node corepack git curl bash sha256sum tar; do command -v "$tool" >/dev/null; done
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
. /etc/os-release
test "$ID:$VERSION_CODENAME" = debian:bookworm
arch=$(dpkg --print-architecture)
case "$arch" in arm64|amd64) ;; *) echo "ERROR: unsupported build architecture $arch" >&2; exit 1 ;; esac

packages=()
postgres=false
docker_cli=false
secret=false
case "$job" in
  gitlab_migration_validation|unit_tests) packages+=(ruby=1:3.1) ;;
  semgrep_source_analysis) packages+=(python3-venv=3.11.2-1+b1) ;;
  secret_scan) secret=true ;;
  database_isolation) postgres=true; docker_cli=true ;;
  nightly_full_test|deploy_staging|deploy_production|prod_drift) postgres=true ;;
  e2e_local) postgres=true; docker_cli=true; packages+=(qemu-user-static=1:7.2+dfsg-7+deb12u18+b3) ;;
  all) postgres=true; docker_cli=true; secret=true; packages+=(ruby=1:3.1 python3-venv=3.11.2-1+b1 qemu-user-static=1:7.2+dfsg-7+deb12u18+b3) ;;
  guards_build|typecheck|lint|cve_scan|dependency_review|contract_tests|test_database_drift|audit_marker_gate|memory_guard|contract_canary|supabase_advisor|deploy_rag_beta|inngest_sync|create_release_branch|release_merge_back|dependency_updates|dependency_controls_gap|dependency_ignore_signal_blocked) ;;
  *) echo "ERROR: unreviewed CI tool profile: $job" >&2; exit 1 ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if "$postgres"; then
  curl --fail --silent --show-error --location https://www.postgresql.org/media/keys/ACCC4CF8.asc --output "$tmp/pgdg.asc"
  printf '%s  %s\n' 0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76 "$tmp/pgdg.asc" | sha256sum --check --strict
  install -m 644 "$tmp/pgdg.asc" /usr/share/keyrings/atc-pgdg.asc
  # The archive, not the live repository: that one keeps only the newest few builds of each
  # package, so an exact pin there stops installing within weeks (#664).
  printf '%s\n' "deb [arch=$arch signed-by=/usr/share/keyrings/atc-pgdg.asc] https://apt-archive.postgresql.org/pub/repos/apt bookworm-pgdg-archive main" >/etc/apt/sources.list.d/atc-pgdg.list
  packages+=(postgresql-client-17=17.11-1.pgdg12+2 postgresql-client-common=293.pgdg12+1 libpq5=18.6-1.pgdg12+2 jq=1.6-2.1+deb12u3 libjq1=1.6-2.1+deb12u3)
fi
if (( ${#packages[@]} )); then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends "${packages[@]}"
  for package in "${packages[@]}"; do
    test "$(dpkg-query -W -f='${Version}' "${package%%=*}")" = "${package#*=}"
  done
fi
if "$secret"; then
  case "$arch" in
    arm64) leak_arch=arm64; leak_hash=5f2edbe1f49f7b920f9e06e90759947d3c5dfc16f752fb93aaafc17e9d14cf07 ;;
    amd64) leak_arch=x64; leak_hash=9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c ;;
  esac
  curl --fail --silent --show-error --location "https://github.com/gitleaks/gitleaks/releases/download/v8.24.3/gitleaks_8.24.3_linux_${leak_arch}.tar.gz" --output "$tmp/gitleaks.tar.gz"
  printf '%s  %s\n' "$leak_hash" "$tmp/gitleaks.tar.gz" | sha256sum --check --strict
  tar -xzf "$tmp/gitleaks.tar.gz" -C "$tmp" gitleaks
  install -m 755 "$tmp/gitleaks" /usr/local/bin/gitleaks
  test "$(gitleaks version)" = 8.24.3
fi
if "$docker_cli"; then
  case "$arch" in
    arm64) docker_arch=aarch64; docker_hash=de54e37157f45a43f42f6271302372d95c0eb992cc35ecaee74989bb14058c94 ;;
    amd64) docker_arch=x86_64; docker_hash=5c0d19f31fece1accd0358bb8cff591fe25d7b6cba19f0fd412cbfdc07f75ff6 ;;
  esac
  curl --fail --silent --show-error --location "https://download.docker.com/linux/static/stable/${docker_arch}/docker-28.5.1.tgz" --output "$tmp/docker.tgz"
  printf '%s  %s\n' "$docker_hash" "$tmp/docker.tgz" | sha256sum --check --strict
  tar -xzf "$tmp/docker.tgz" -C "$tmp" docker/docker
  install -m 755 "$tmp/docker/docker" /usr/local/bin/docker
  docker --version | grep -F 'Docker version 28.5.1,'
  if [[ "$arch" == arm64 && ( "$job" == e2e_local || "$job" == all ) ]]; then qemu-x86_64-static --version; fi
fi
if "$postgres"; then
  for tool in psql pg_dump pg_restore createdb; do "$tool" --version | grep -E ' 17\.11([ .]|$)'; done
  jq --version
fi
case "$job" in gitlab_migration_validation|unit_tests|all) ruby -rjson -ryaml -e 'puts RUBY_VERSION';; esac
case "$job" in semgrep_source_analysis|all) python3 -m venv "$tmp/venv"; "$tmp/venv/bin/pip" --version;; esac
printf 'OK: installed and executed the %s tool profile on %s.\n' "$job" "$arch"
