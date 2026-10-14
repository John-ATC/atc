#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

base=${CI_MERGE_REQUEST_DIFF_BASE_SHA:-}
head=${CI_COMMIT_SHA:-}
if [[ ! "$base" =~ ^[0-9a-f]{40}$ ]] || [[ ! "$head" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: merge-request diff base and head must be full Git SHAs." >&2
  exit 1
fi

git -c core.quotePath=true diff --binary --full-index --no-ext-diff --no-textconv \
  --diff-algorithm=myers --no-indent-heuristic --unified=3 --inter-hunk-context=0 \
  --no-renames --src-prefix=a/ --dst-prefix=b/ --no-color "$base...$head" |
  node -e 'const crypto=require("node:crypto"); const h=crypto.createHash("sha256"); process.stdin.on("data",d=>h.update(d)).on("end",()=>console.log(h.digest("hex")));'
