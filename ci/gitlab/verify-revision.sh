#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

expected=${1:-${CI_COMMIT_SHA:-}}
if [[ ! "$expected" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "ERROR: expected revision must be a full 40-character Git SHA." >&2
  exit 1
fi

# HEAD alone is not enough: a reused checkout can contain changed bytes under the
# expected commit. Reuse the no-follow tracked-blob verifier used by owned health.
node --input-type=module -e '
  import { checkedSource } from "./ci/gitlab/owned-isolation-provenance.mjs";
  try {
    console.log(checkedSource(process.cwd(), process.argv[1]).commit);
  } catch {
    console.error("ERROR: source mismatch: checkout bytes differ from the expected revision.");
    process.exit(1);
  }
' "$expected"
