#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  RELEASE_VERSION CI_API_V4_URL CI_PROJECT_ID CI_COMMIT_SHA CI_SERVER_URL CI_PROJECT_PATH CI_JOB_TOKEN
if [[ ! "$RELEASE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: RELEASE_VERSION must be x.y.z." >&2
  exit 1
fi
branch="release/${RELEASE_VERSION}"

# The Free plan issues no project access token, so this pushes with the job token (#652). That
# needs the project setting "Allow Git push requests to the repository". The header keeps the
# token out of the remote URL and out of git's error output. It is scoped to these calls:
# assert-git-metadata.sh rejects an inherited GIT_CONFIG_*.
remote="${CI_SERVER_URL}/${CI_PROJECT_PATH}.git"
auth="Authorization: Basic $(printf 'gitlab-ci-token:%s' "$CI_JOB_TOKEN" | base64 | tr -d '\n')"
remote_git() {
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader GIT_CONFIG_VALUE_0="$auth" git "$@"
}

lookup=0
existing=$(remote_git ls-remote --exit-code --heads "$remote" "refs/heads/${branch}") || lookup=$?
if ((lookup == 0)); then
  # Only a branch already at this exact commit is resumed, so an earlier run that pushed it and
  # then failed to trigger can be retried; no other source can start a release pipeline. Any
  # re-run at the same commit triggers again, and every deploy step in it is manual.
  if [[ "${existing%%[[:space:]]*}" != "$CI_COMMIT_SHA" ]]; then
    echo "ERROR: ${branch} already exists at another commit." >&2
    exit 1
  fi
  echo "${branch} already exists at ${CI_COMMIT_SHA}; triggering its release pipeline again."
elif ((lookup == 2)); then
  ci/gitlab/verify-revision.sh "$CI_COMMIT_SHA"
  # An empty lease makes the push create-only, so a branch created since the check is refused
  # rather than fast-forwarded.
  remote_git push --force-with-lease="refs/heads/${branch}:" "$remote" "${CI_COMMIT_SHA}:refs/heads/${branch}"
else
  echo "ERROR: could not check whether ${branch} exists (git ls-remote exit ${lookup})." >&2
  exit 1
fi

# A job-token push starts no pipeline, so start the release pipeline here.
curl --fail --silent --show-error --request POST \
  --form "token=${CI_JOB_TOKEN}" \
  --form "ref=${branch}" \
  "${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/trigger/pipeline" >/dev/null
