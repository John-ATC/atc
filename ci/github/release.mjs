// The release steps of .github/workflows/release.yaml (#665): which commit may become a release
// branch, pushing it, tagging it, and whether a release has come back to the default branch.
// Every refusal names what was checked. `gh` and `git` are passed in so the tests run offline.
// Run: node ci/github/release.mjs require-environment|require-green-verify|create-check|push-branch|tag|merge-back
import { execFileSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export class Refusal extends Error {}
const refuse = message => { throw new Refusal(message); };

const versionPattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const shaPattern = /^[0-9a-f]{40}$/;
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const need = (value, pattern, what) => (typeof value === "string" && pattern.test(value) ? value : refuse(what));
const names = input => ({
  version: need(input.version, versionPattern, "the version must be x.y.z, digits only, with no leading zeros"),
  repository: need(input.repository, repositoryPattern, "the repository name is missing or malformed"),
  defaultBranch: need(input.defaultBranch, /^[A-Za-z0-9_.-]+$/, "the default branch name is missing or malformed"),
});
const api = (gh, path, extra = []) => JSON.parse(gh(["api", path, ...extra]));

/** The one ref with exactly this name, or null. `matching-refs` matches by prefix, so v1.2.3 also returns v1.2.30. */
function exactRef(gh, repository, ref) {
  return api(gh, `repos/${repository}/git/matching-refs/${ref}`).find(found => found.ref === `refs/${ref}`) ?? null;
}
function tagCommit(gh, repository, tag) {
  const ref = exactRef(gh, repository, `tags/${tag}`);
  if (!ref) return null;
  // An annotated tag points at a tag object, which points at the commit.
  const target = ref.object.type === "tag" ? api(gh, `repos/${repository}/git/tags/${ref.object.sha}`).object : ref.object;
  return target.type === "commit" ? need(target.sha, shaPattern, `tag ${tag} does not resolve to a commit`) : refuse(`tag ${tag} does not point at a commit`);
}
/** True when `ancestor` is `descendant` or one of its ancestors. */
function contains(gh, repository, ancestor, descendant) {
  const status = api(gh, `repos/${repository}/compare/${ancestor}...${descendant}`).status;
  if (!["ahead", "identical", "behind", "diverged"].includes(status)) throw new Error("unexpected answer comparing two commits");
  return status === "ahead" || status === "identical";
}
/** Refuses unless `database_isolation` succeeded in the newest Integration run for exactly this commit, pushed to the branch. */
function requireIsolation(gh, repository, sha, branch) {
  const runs = api(gh, `repos/${repository}/actions/workflows/integration.yaml/runs?head_sha=${sha}&event=push&per_page=100`).workflow_runs
    .filter(run => run.head_sha === sha && run.event === "push" && run.head_branch === branch)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id));
  if (!runs.length) refuse(`no Integration run exists for this exact commit on ${branch}`);
  // The latest attempt's jobs: a re-run replaces the outcome of the attempt before it.
  const jobs = api(gh, `repos/${repository}/actions/runs/${runs[0].id}/jobs?filter=latest&per_page=100`).jobs.filter(job => job.name === "database_isolation");
  if (jobs.length !== 1) refuse(`the newest Integration run for this commit on ${branch} has no database_isolation job`);
  if (jobs[0].status !== "completed") refuse(`database_isolation has not finished for this commit on ${branch}`);
  if (jobs[0].conclusion !== "success") refuse(`database_isolation did not succeed for this commit on ${branch}; no release is tagged until it does (#696)`);
}
/** Refuses unless the newest Verify run for exactly this commit, started by a push to one of the branches, succeeded. */
function requireGreenVerify(gh, repository, sha, branches) {
  const runs = api(gh, `repos/${repository}/actions/workflows/verify.yaml/runs?head_sha=${sha}&event=push&per_page=100`).workflow_runs
    .filter(run => run.head_sha === sha && run.event === "push" && branches.includes(run.head_branch))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id));
  const where = `on ${branches.join(" or ")}`;
  if (!runs.length) refuse(`no Verify run exists for this exact commit ${where}`);
  if (runs[0].status !== "completed") refuse(`the Verify run for this commit ${where} has not finished`);
  if (runs[0].conclusion !== "success") refuse(`the newest Verify run for this commit ${where} did not succeed`);
}

// Which Environment an action needs, and the branches it must be limited to. An Environment's
// branch limit is the real control: a workflow edited on any other branch cannot reach its
// secrets. A job that names an Environment that does not exist makes GitHub create it with no
// protection at all, so this is asked by a job that names none, before the job that does.
const environments = {
  create_release_branch: { name: "release-automation", branches: ["dev"] },
  release_token_expiry: { name: "release-automation", branches: ["dev"] },
  deploy_rag_beta: { name: "beta-atc-rag", branches: ["dev"] },
  inngest_sync: { name: "production", branches: ["dev", "release/*"], reviewed: true },
  tag_release: null,
  release_merge_back: null,
};
export function requireEnvironment({ action, repository, gh }) {
  if (!Object.hasOwn(environments, action)) refuse("unknown action");
  if (!environments[action]) return `${action} uses no Environment`;
  const { name, branches, reviewed } = environments[action];
  need(repository, repositoryPattern, "the repository name is missing or malformed");
  let environment, policies;
  try {
    environment = api(gh, `repos/${repository}/environments/${name}`);
    policies = api(gh, `repos/${repository}/environments/${name}/deployment-branch-policies?per_page=100`);
  } catch { refuse(`the Environment ${name} does not exist or cannot be read; it must be created, with its protection, before ${action} runs`); }
  // "Protected branches" would admit any branch that gains protection later; only named branches are reviewed.
  const limit = environment.deployment_branch_policy;
  if (limit?.custom_branch_policies !== true || limit?.protected_branches !== false) refuse(`the Environment ${name} is not limited to named branches`);
  const entries = (policies.branch_policies ?? []).map(policy => `${policy.type}:${policy.name}`).sort();
  const expected = branches.map(branch => `branch:${branch}`).sort();
  if (policies.total_count !== entries.length || entries.join("\n") !== expected.join("\n")) refuse(`the Environment ${name} must admit exactly the branches ${branches.join(" and ")}`);
  if (reviewed) {
    const owner = repository.split("/")[0];
    const rule = environment.protection_rules?.find(found => found.type === "required_reviewers");
    if (!rule?.reviewers?.some(reviewer => reviewer.type === "User" && reviewer.reviewer?.login === owner)) refuse(`the Environment ${name} does not require ${owner}'s approval`);
    if (environment.can_admins_bypass !== false) refuse(`the Environment ${name} lets administrators skip its approval`);
  }
  return `the Environment ${name} exists and has its protection`;
}

/** Decides whether `commit` may become release/x.y.z. @returns {{ sha: string, branch: string, push: boolean }} */
export function createCheck(input) {
  const { version, repository, defaultBranch } = names(input), { gh } = input;
  const sha = need(input.commit, shaPattern, "the commit must be a full 40-character SHA");
  const branch = `release/${version}`;
  if (!contains(gh, repository, sha, defaultBranch)) refuse(`the commit is not on ${defaultBranch}`);
  requireGreenVerify(gh, repository, sha, [defaultBranch]);
  if (exactRef(gh, repository, `tags/v${version}`)) refuse(`tag v${version} already exists`);
  const existing = exactRef(gh, repository, `heads/${branch}`);
  if (existing && existing.object.sha !== sha) refuse(`${branch} already exists at another commit`);
  return { sha, branch, push: !existing };
}

/** For a deploy from the default branch: its Verify run for exactly this commit must be green. */
export function requireDeployable(input) {
  const { repository, defaultBranch } = names({ ...input, version: "0.0.0" });
  requireGreenVerify(input.gh, repository, need(input.commit, shaPattern, "the commit must be a full 40-character SHA"), [defaultBranch]);
  return `the Verify run for ${input.commit} on ${defaultBranch} succeeded`;
}

/** Creates release/x.y.z at `sha` with the release token, which is what lets the push start workflows. */
export function pushBranch(input) {
  const { version, repository } = names({ ...input, defaultBranch: "x" });
  const sha = need(input.sha, shaPattern, "the commit must be a full 40-character SHA");
  if (!input.token) refuse("RELEASE_TOKEN is not set: store the release token in the Environment release-automation");
  if (/\s/.test(input.token)) refuse("RELEASE_TOKEN contains whitespace");
  // In a header, through the environment: never in the URL, the arguments or git's error output.
  const header = `Authorization: Basic ${Buffer.from(`x-access-token:${input.token}`).toString("base64")}`;
  // An empty lease makes the push create-only: a branch created since the check is refused, not moved.
  input.git(["push", `--force-with-lease=refs/heads/release/${version}:`, `https://github.com/${repository}.git`, `${sha}:refs/heads/release/${version}`],
    // The empty value first drops any header a checkout stored, which git would otherwise send as well.
    { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_1: header, GIT_TERMINAL_PROMPT: "0" });
  return `pushed release/${version} at ${sha}`;
}

/** Tags the exact head of release/x.y.z as vX.Y.Z and publishes the release. @returns {string[]} what was done */
export function tagRelease(input) {
  const { version, repository, defaultBranch } = names(input), { gh } = input;
  const branch = `release/${version}`, tag = `v${version}`;
  const head = exactRef(gh, repository, `heads/${branch}`);
  if (!head) refuse(`${branch} does not exist`);
  const sha = need(head.object.sha, shaPattern, `${branch} does not resolve to a commit`);
  requireGreenVerify(gh, repository, sha, [branch, defaultBranch]);
  requireIsolation(gh, repository, sha, branch);
  const done = [];
  const tagged = tagCommit(gh, repository, tag);
  if (tagged && tagged !== sha) refuse(`tag ${tag} already exists at another commit than the head of ${branch}`);
  if (tagged) done.push(`tag ${tag} already at ${sha}`);
  else { gh(["api", "--method", "POST", `repos/${repository}/git/refs`, "-f", `ref=refs/tags/${tag}`, "-f", `sha=${sha}`]); done.push(`created tag ${tag} at ${sha}`); }
  if (api(gh, `repos/${repository}/releases?per_page=100`).some(release => release.tag_name === tag)) done.push(`release ${tag} already published`);
  else { gh(["api", "--method", "POST", `repos/${repository}/releases`, "-f", `tag_name=${tag}`, "-f", `name=${tag}`, "-F", "generate_release_notes=true"]); done.push(`published release ${tag}`); }
  return done;
}

/** Passes when what was released as vX.Y.Z is in the default branch. @returns {string} how */
export function mergeBack(input) {
  const { version, repository, defaultBranch } = names(input), { gh } = input;
  const released = tagCommit(gh, repository, `v${version}`) ?? refuse(`tag v${version} does not exist, so nothing was released under that version`);
  if (contains(gh, repository, released, defaultBranch)) return `the released commit is in ${defaultBranch}`;
  const source = `merge-back/${version}`;
  const merged = api(gh, `repos/${repository}/pulls?state=closed&base=${defaultBranch}&head=${repository.split("/")[0]}:${source}&per_page=100`)
    // The name alone proves nothing (#658): the pull request must be merged, from this repository, and
    // its head must contain the released commit.
    .filter(pull => pull.merged_at && pull.base?.ref === defaultBranch && pull.head?.ref === source && pull.head?.repo?.full_name === repository && shaPattern.test(pull.head?.sha ?? ""))
    .find(pull => contains(gh, repository, released, pull.head.sha));
  if (merged) return `pull request #${merged.number} from ${source} carried the released commit into ${defaultBranch}`;
  refuse(`v${version} has commits ${defaultBranch} lacks, and no merged pull request from ${source} into ${defaultBranch} contains the released commit. Create ${source} from the tag, open a pull request from it into ${defaultBranch}, and run this again once it has merged`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const env = process.env;
  const gh = args => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
  const git = (args, extra) => execFileSync("git", args, { env: { ...env, ...extra }, stdio: ["ignore", "inherit", "inherit"] });
  const input = { version: env.RELEASE_VERSION, repository: env.GITHUB_REPOSITORY, defaultBranch: env.ATC_DEFAULT_BRANCH, gh, git };
  const output = pairs => { for (const [key, value] of Object.entries(pairs)) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`); };
  try {
    switch (process.argv[2]) {
      case "require-environment": console.log(`OK: ${requireEnvironment({ action: env.RELEASE_ACTION, repository: env.GITHUB_REPOSITORY, gh })}.`); break;
      case "create-check": {
        const result = createCheck({ ...input, commit: env.RELEASE_COMMIT || env.GITHUB_SHA });
        output(result);
        console.log(result.push ? `OK: ${result.sha} may become ${result.branch}.` : `OK: ${result.branch} already exists at ${result.sha}; nothing to push.`);
        break;
      }
      case "push-branch":
        // GitHub masks the stored secret in logs, not the form git sends; mask that too.
        if (env.RELEASE_TOKEN) console.log(`::add-mask::${Buffer.from(`x-access-token:${env.RELEASE_TOKEN}`).toString("base64")}`);
        console.log(`OK: ${pushBranch({ ...input, sha: env.RELEASE_SHA, token: env.RELEASE_TOKEN })}.`); break;
      case "require-green-verify": console.log(`OK: ${requireDeployable({ ...input, commit: env.GITHUB_SHA })}.`); break;
      case "tag": console.log(tagRelease(input).map(line => `OK: ${line}.`).join("\n")); break;
      case "merge-back": console.log(`OK: ${mergeBack(input)}.`); break;
      default: throw new Refusal("unknown step");
    }
  } catch (error) {
    // A refusal is this script's own sentence. Anything else may quote a command line, so only its kind is shown.
    console.error(error instanceof Refusal ? `ERROR: refused: ${error.message}.` : `ERROR: ${process.argv[2]} could not finish (${error.constructor.name}${/^E[A-Z]+$/.test(error.code ?? "") ? ` ${error.code}` : ""}${error.status ? `, exit ${error.status}` : ""}); see the output above.`);
    process.exit(1);
  }
}
