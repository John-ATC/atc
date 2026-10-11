#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"

control=${1:?control name required}
reason=${2:?blocked reason required}
falsifier=${3:?falsifier required}

echo "BLOCKED CONTROL: $control" >&2
echo "Reason: $reason" >&2
echo "Unblock when: $falsifier" >&2
exit 1
