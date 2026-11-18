#!/usr/bin/env bash
set -euo pipefail
bash "$(dirname "${BASH_SOURCE[0]}")/assert-git-metadata.sh"
ci/gitlab/verify-revision.sh "${CI_COMMIT_SHA:-}"

ci/gitlab/require-vars.sh \
  CI_API_V4_URL CI_PROJECT_ID CI_PROJECT_URL CI_COMMIT_SHA CI_COMMIT_REF_NAME CI_JOB_TOKEN
version=${CI_COMMIT_REF_NAME#release/}
merge_back="merge-back/${version}"

# A release cut from dev with nothing added is already in dev.
git fetch --quiet origin "+refs/heads/dev:refs/remotes/origin/dev"
if git merge-base --is-ancestor "$CI_COMMIT_SHA" origin/dev; then
  exit 0
fi

# Otherwise its fixes return through an ordinary audited MR, which the job token cannot open
# (#652). That MR comes from a branch cut at the tag: rebasing the protected release branch for
# the semi-linear merge would move it off the deployed commit and start another release
# pipeline (#655). This job runs apart from deploy_production so retrying it redeploys nothing.
# It trusts the merge-back MR by branch name; checking its content is #658.
merged=$(curl --fail --silent --show-error --get \
  --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
  --data-urlencode 'state=merged' \
  --data-urlencode "source_branch=${merge_back}" \
  --data-urlencode 'target_branch=dev' \
  "${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests" | node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      const v=JSON.parse(s); if(!Array.isArray(v)) process.exit(1);
      process.stdout.write(String(v.length));
    });
  ')
if ((merged > 0)); then
  exit 0
fi
echo "ERROR: ${CI_COMMIT_REF_NAME} has commits dev lacks, and no ${merge_back} MR into dev has merged." >&2
echo "Production is already deployed. Create branch ${merge_back} from tag v${version}, open an MR from it into dev," >&2
echo "and retry this job once it merges: ${CI_PROJECT_URL}/-/branches/new?branch_name=${merge_back}&ref=v${version}" >&2
exit 1
