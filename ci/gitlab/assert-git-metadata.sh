#!/usr/bin/env bash
set -euo pipefail

# A matching HEAD does not prove that Git is reading the checkout's index/tree.
# Reject presence, including empty values, before any consumer or setup command.
for variable in GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE GIT_INDEX_FILE \
  GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CEILING_DIRECTORIES \
  GIT_DISCOVERY_ACROSS_FILESYSTEM GIT_NAMESPACE GIT_REPLACE_REF_BASE \
  GIT_NO_REPLACE_OBJECTS GIT_SHALLOW_FILE GIT_CONFIG_SYSTEM GIT_CONFIG_NOSYSTEM \
  GIT_CONFIG GIT_CONFIG_GLOBAL GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT; do
  if [[ ${!variable+x} ]]; then
    printf 'ERROR: inherited Git metadata override is forbidden: %s\n' "$variable" >&2
    exit 1
  fi
done
while IFS= read -r variable; do
  case "$variable" in
    GIT_CONFIG_KEY_*|GIT_CONFIG_VALUE_*)
      printf 'ERROR: inherited Git metadata override is forbidden: %s\n' "$variable" >&2
      exit 1
      ;;
  esac
done < <(compgen -e)

# Native replacements can redirect revision traversal without any environment override.
# Inspect metadata with replacement processing disabled before trusting Git consumers.
if ! replacements=$(git --no-replace-objects for-each-ref --format='%(refname)' refs/replace/ 2>/dev/null); then
  echo 'ERROR: cannot inspect checkout Git metadata.' >&2
  exit 1
fi
if [[ -n $replacements ]]; then
  echo 'ERROR: native Git replacement metadata is forbidden.' >&2
  exit 1
fi
grafts=$(git --no-replace-objects rev-parse --git-path info/grafts)
if [[ -e $grafts ]]; then
  echo 'ERROR: native Git graft metadata is forbidden.' >&2
  exit 1
fi
