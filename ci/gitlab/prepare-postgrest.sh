#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/require-vars.sh POSTGREST_SHA256
if [[ ! "$POSTGREST_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo 'ERROR: reviewed PostgREST archive checksum is required.' >&2
  exit 1
fi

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
    command -v qemu-x86_64-static >/dev/null
    cat >.ci-bin/postgrest <<EOF
#!/usr/bin/env bash
# GHC reserves 1 TiB by default; QEMU can exhaust the cgroup translating it.
# Bound only this process so GHC retries a smaller reservation (proved on ARM).
ulimit -v 2097152
exec qemu-x86_64-static "$PWD/.ci-bin/postgrest-amd64" "\$@" +RTS -N1 -M256m -RTS
EOF
    ;;
  *) echo "ERROR: unsupported runner architecture: $(uname -m)" >&2; exit 1 ;;
esac
chmod +x .ci-bin/postgrest .ci-bin/postgrest-amd64
"$PWD/.ci-bin/postgrest" --version

