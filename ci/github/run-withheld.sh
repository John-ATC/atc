#!/usr/bin/env bash
# Runs a check whose output must not reach a public log: what differs in a live database, or an
# advisor finding, describes an unfixed weakness, and this repository's logs are public. The
# output stays in a file on the runner, discarded with it; the log gets the receipt (check names
# and exit codes) and whether the check passed. The detail is read by running the check locally.
# usage: ci/github/run-withheld.sh LABEL RECEIPT_FILE|- COMMAND [ARG...]
set -euo pipefail
label=${1:?usage: run-withheld.sh LABEL RECEIPT_FILE|- COMMAND [ARG...]}
receipt=${2:?}
shift 2
(($#)) || { echo "ERROR: no command to run." >&2; exit 2; }
[[ "$label" =~ ^[a-z_]+$ ]] || { echo "ERROR: the label must be a job name." >&2; exit 2; }
status=0
"$@" >"${RUNNER_TEMP:?}/$label.log" 2>&1 || status=$?
if [[ "$receipt" != - ]]; then
  cat "$receipt" 2>/dev/null || echo "No receipt was written: the checks did not start."
fi
if ((status != 0)); then
  echo "ERROR: $label failed (exit $status). Its output is withheld from this public log; run the same check locally to read it (docs/cicd/github-actions-port.md)." >&2
  exit "$status"
fi
echo "OK: $label passed."
