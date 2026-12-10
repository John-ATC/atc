// Tests for the release workflow (#665, part 1), its steps and the token-expiry check. No network:
// `gh`, `git` and `fetch` are stand-ins. Loaded by test-github-port.mjs; also runs alone:
// node ci/github/test-release.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Refusal, createCheck, mergeBack, pushBranch, requireDeployable, requireEnvironment, tagRelease } from "./release.mjs";
import { checkExpiry, warnDays } from "./token-expiry.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const repository = "example/repo", defaultBranch = "dev";
const a = "a".repeat(40), b = "b".repeat(40), c = "c".repeat(40), d = "d".repeat(40);
const refused = (run, pattern) => assert.throws(run, error => error instanceof Refusal && pattern.test(error.message), String(pattern));

// A recorded `gh api`: GET paths answer from `routes`; an unknown path fails like a 404; writes are kept.
function fake(routes) {
  const writes = [], reads = [];
  const gh = args => {
    assert.equal(args[0], "api");
    if (args[1] === "--method") { assert.equal(args[2], "POST"); writes.push(args.slice(3)); return "{}"; }
    reads.push(args[1]);
    assert.equal(args.length, 2, "a read passes a path and nothing else");
    if (!Object.hasOwn(routes, args[1])) throw new Error(`gh: Not Found (HTTP 404): ${args[1]}`);
    return JSON.stringify(routes[args[1]]);
  };
  return { gh, writes, reads };
}
const refs = (...list) => list.map(([ref, sha, type = "commit"]) => ({ ref: `refs/${ref}`, object: { sha, type } }));
const run = (sha, branch, status, conclusion, created = "2026-12-10T00:00:00Z", id = 1) => ({ id, head_sha: sha, head_branch: branch, event: "push", status, conclusion, created_at: created });
const runsPath = sha => `repos/${repository}/actions/workflows/verify.yaml/runs?head_sha=${sha}&event=push&per_page=100`;
const integrationPath = sha => `repos/${repository}/actions/workflows/integration.yaml/runs?head_sha=${sha}&event=push&per_page=100`;
const jobsPath = id => `repos/${repository}/actions/runs/${id}/jobs?filter=latest&per_page=100`;
const compare = (base, head) => `repos/${repository}/compare/${base}...${head}`;
const matching = ref => `repos/${repository}/git/matching-refs/${ref}`;

// --- create_release_branch: which commit may become a release branch ---------------------------
{
  const base = { [compare(a, "dev")]: { status: "ahead" }, [runsPath(a)]: { workflow_runs: [run(a, "dev", "completed", "success")] }, [matching("tags/v1.2.3")]: [], [matching("heads/release/1.2.3")]: [] };
  const input = (routes, extra = {}) => ({ version: "1.2.3", commit: a, repository, defaultBranch, gh: fake(routes).gh, ...extra });
  assert.deepEqual(createCheck(input(base)), { sha: a, branch: "release/1.2.3", push: true });
  // The head of dev itself.
  assert.equal(createCheck(input({ ...base, [compare(a, "dev")]: { status: "identical" } })).push, true);
  // Retrying after a push that already happened changes nothing.
  assert.deepEqual(createCheck(input({ ...base, [matching("heads/release/1.2.3")]: refs(["heads/release/1.2.3", a]) })), { sha: a, branch: "release/1.2.3", push: false });
  // A longer name that shares the prefix is another ref.
  assert.equal(createCheck(input({ ...base, [matching("tags/v1.2.3")]: refs(["tags/v1.2.30", b]), [matching("heads/release/1.2.3")]: refs(["heads/release/1.2.31", b]) })).push, true);

  for (const version of [undefined, "", "1.2", "1.2.3.4", "v1.2.3", "1.2.x", "01.2.3", "1.2.3-rc1", "1.2.3 ", "1.2.3\n", "1.2.3/../x", "release/1.2.3"]) refused(() => createCheck(input(base, { version })), /version must be x\.y\.z/);
  for (const commit of [undefined, "", "dev", a.slice(0, 12), a.toUpperCase(), `${a}\n`, `${a} `]) refused(() => createCheck(input(base, { commit })), /full 40-character SHA/);
  for (const status of ["behind", "diverged"]) refused(() => createCheck(input({ ...base, [compare(a, "dev")]: { status } })), /not on dev/);
  // Verify: missing, unfinished, failed, cancelled, or green only for another commit, branch or event.
  refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [] } })), /no Verify run exists/);
  refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [run(a, "dev", "in_progress", null)] } })), /has not finished/);
  refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [run(a, "dev", "queued", null)] } })), /has not finished/);
  for (const conclusion of ["failure", "cancelled", "skipped", "timed_out", "neutral", null]) refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [run(a, "dev", "completed", conclusion)] } })), /did not succeed/);
  refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [run(b, "dev", "completed", "success")] } })), /no Verify run exists/);
  refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [run(a, "feature/x", "completed", "success"), run(a, "release/1.2.3", "completed", "success")] } })), /no Verify run exists/);
  refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [{ ...run(a, "dev", "completed", "success"), event: "pull_request" }] } })), /no Verify run exists/);
  // The newest run decides: an old success does not outlive a later failure, in either listing order.
  const older = run(a, "dev", "completed", "success", "2026-12-09T00:00:00Z", 1), newer = run(a, "dev", "completed", "failure", "2026-12-10T00:00:00Z", 2);
  for (const workflow_runs of [[older, newer], [newer, older]]) refused(() => createCheck(input({ ...base, [runsPath(a)]: { workflow_runs } })), /did not succeed/);
  assert.equal(createCheck(input({ ...base, [runsPath(a)]: { workflow_runs: [{ ...newer, conclusion: "success" }, { ...older, conclusion: "failure" }] } })).push, true);
  refused(() => createCheck(input({ ...base, [matching("tags/v1.2.3")]: refs(["tags/v1.2.3", a]) })), /tag v1\.2\.3 already exists/);
  refused(() => createCheck(input({ ...base, [matching("heads/release/1.2.3")]: refs(["heads/release/1.2.3", b]) })), /already exists at another commit/);
  // A commit GitHub does not know, or any failed lookup, is an error and never a pass.
  const { [compare(a, "dev")]: _dropped, ...unknownCommit } = base;
  assert.throws(() => createCheck(input(unknownCommit)), error => !(error instanceof Refusal));
  assert.throws(() => createCheck(input({ ...base, [compare(a, "dev")]: { status: "surprise" } })));
  // Checking writes nothing.
  const recorded = fake(base);
  createCheck({ version: "1.2.3", commit: a, repository, defaultBranch, gh: recorded.gh });
  assert.equal(recorded.writes.length, 0);
}

// --- push-branch: the token goes in a header through the environment, and the push only creates --
{
  const token = "github_pat_FIXTURE0123456789";
  const calls = [];
  const git = (args, env) => calls.push({ args, env });
  assert.equal(pushBranch({ version: "1.2.3", sha: a, repository, token, git }), `pushed release/1.2.3 at ${a}`);
  assert.deepEqual(calls[0].args, ["push", "--force-with-lease=refs/heads/release/1.2.3:", "https://github.com/example/repo.git", `${a}:refs/heads/release/1.2.3`]);
  assert.deepEqual(Object.keys(calls[0].env).sort(), ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_KEY_1", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_VALUE_1", "GIT_TERMINAL_PROMPT"]);
  // A header a checkout stored is reset first: two Authorization headers are refused by GitHub (HTTP 400).
  assert.deepEqual([calls[0].env.GIT_CONFIG_COUNT, calls[0].env.GIT_CONFIG_KEY_0, calls[0].env.GIT_CONFIG_VALUE_0], ["2", "http.https://github.com/.extraheader", ""]);
  assert.equal(calls[0].env.GIT_CONFIG_KEY_1, "http.https://github.com/.extraheader");
  assert.equal(calls[0].env.GIT_CONFIG_VALUE_1, `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`);
  assert.doesNotMatch(JSON.stringify(calls[0].args), new RegExp(`${token}|${Buffer.from(`x-access-token:${token}`).toString("base64")}|@`), "the token must never be in the URL or the arguments");
  for (const [extra, pattern] of [[{ token: undefined }, /RELEASE_TOKEN is not set/], [{ token: "" }, /RELEASE_TOKEN is not set/], [{ token: "a b" }, /whitespace/], [{ token: "a\nb" }, /whitespace/],
    [{ sha: "dev" }, /full 40-character SHA/], [{ version: "1.2" }, /version must be/], [{ repository: "example/repo.git/../x" }, /repository name/], [{ repository: "x" }, /repository name/]]) {
    const before = calls.length;
    refused(() => pushBranch({ version: "1.2.3", sha: a, repository, token, git, ...extra }), pattern);
    assert.equal(calls.length, before, "a refused push must not reach git");
  }
  // Against a real git: the reset is read after a header stored in the repository's config, and ours after the reset.
  {
    const temp = mkdtempSync(path.join(tmpdir(), "atc-release-hdr-"));
    try {
      const env = { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: "1" };
      spawnSync("git", ["init", "-q", temp], { env });
      spawnSync("git", ["-C", temp, "config", "--add", "http.https://github.com/.extraheader", "AUTHORIZATION: basic stored"], { env });
      const pushEnv = {};
      pushBranch({ version: "1.2.3", sha: a, repository, token, git: (_args, extra) => Object.assign(pushEnv, extra) });
      const seen = spawnSync("git", ["-C", temp, "config", "--get-all", "http.https://github.com/.extraheader"], { env: { ...env, ...pushEnv }, encoding: "utf8" }).stdout.replace(/\n$/, "").split("\n");
      // git's HTTP layer drops every header listed before an empty value, so the stored one must come before it.
      assert.deepEqual(seen, ["AUTHORIZATION: basic stored", "", pushEnv.GIT_CONFIG_VALUE_1], "the reset must come after the stored header and before ours");
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }
  // Against a real git and a local remote: the push creates the branch and refuses to move it.
  const temp = mkdtempSync(path.join(tmpdir(), "atc-release-"));
  try {
    const sh = (args, cwd) => { const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
    sh(["init", "-q", "--bare", "remote.git"], temp); sh(["init", "-q", "work"], temp);
    const work = path.join(temp, "work");
    writeFileSync(path.join(work, "f"), "1"); sh(["add", "f"], work); sh(["commit", "-qm", "one"], work); const one = sh(["rev-parse", "HEAD"], work);
    writeFileSync(path.join(work, "f"), "2"); sh(["commit", "-qam", "two"], work); const two = sh(["rev-parse", "HEAD"], work);
    const push = sha => spawnSync("git", ["push", "--force-with-lease=refs/heads/release/1.2.3:", path.join(temp, "remote.git"), `${sha}:refs/heads/release/1.2.3`], { cwd: work, encoding: "utf8", env: { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: "1" } }).status;
    assert.equal(push(one), 0);
    assert.notEqual(push(two), 0, "an existing release branch must not be moved");
    assert.equal(sh(["rev-parse", "refs/heads/release/1.2.3"], path.join(temp, "remote.git")), one);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

// --- tag_release: the exact head of the release branch, once ------------------------------------
{
  const releases = `repos/${repository}/releases?per_page=100`;
  const isolation = (status, conclusion, name = "database_isolation") => ({ jobs: [{ name: "e2e_local", status: "completed", conclusion: "failure" }, { name, status, conclusion }] });
  const base = { [matching("heads/release/1.2.3")]: refs(["heads/release/1.2.3", a]), [runsPath(a)]: { workflow_runs: [run(a, "release/1.2.3", "completed", "success")] },
    [integrationPath(a)]: { workflow_runs: [run(a, "release/1.2.3", "completed", "failure", "2026-12-10T00:00:00Z", 40)] }, [jobsPath(40)]: isolation("completed", "success"), [matching("tags/v1.2.3")]: [], [releases]: [] };
  const tag = routes => { const recorded = fake(routes); return { done: tagRelease({ version: "1.2.3", repository, defaultBranch, gh: recorded.gh }), writes: recorded.writes }; };
  const fresh = tag(base);
  assert.deepEqual(fresh.done, [`created tag v1.2.3 at ${a}`, "published release v1.2.3"]);
  assert.deepEqual(fresh.writes, [[`repos/${repository}/git/refs`, "-f", "ref=refs/tags/v1.2.3", "-f", `sha=${a}`], [`repos/${repository}/releases`, "-f", "tag_name=v1.2.3", "-f", "name=v1.2.3", "-F", "generate_release_notes=true"]]);
  // A release cut from dev with nothing added has its green run on dev.
  assert.equal(tag({ ...base, [runsPath(a)]: { workflow_runs: [run(a, "dev", "completed", "success")] } }).writes.length, 2);
  // Run again after a partial or complete success: nothing is created twice.
  const tagged = { ...base, [matching("tags/v1.2.3")]: refs(["tags/v1.2.3", a]) };
  assert.deepEqual(tag(tagged).writes.map(write => write[0]), [`repos/${repository}/releases`]);
  assert.deepEqual(tag({ ...tagged, [releases]: [{ tag_name: "v1.2.3" }] }), { done: [`tag v1.2.3 already at ${a}`, "release v1.2.3 already published"], writes: [] });
  // An annotated tag is followed to its commit.
  const annotated = { ...base, [matching("tags/v1.2.3")]: refs(["tags/v1.2.3", d, "tag"]), [releases]: [{ tag_name: "v1.2.3" }] };
  assert.equal(tag({ ...annotated, [`repos/${repository}/git/tags/${d}`]: { object: { sha: a, type: "commit" } } }).writes.length, 0);
  const none = routes => { const recorded = fake(routes); return { recorded, call: () => tagRelease({ version: "1.2.3", repository, defaultBranch, gh: recorded.gh }) }; };
  for (const [routes, pattern] of [
    [{ ...base, [matching("heads/release/1.2.3")]: [] }, /release\/1\.2\.3 does not exist/],
    [{ ...base, [matching("heads/release/1.2.3")]: refs(["heads/release/1.2.30", a]) }, /release\/1\.2\.3 does not exist/],
    [{ ...base, [matching("tags/v1.2.3")]: refs(["tags/v1.2.3", b]) }, /already exists at another commit/],
    [{ ...annotated, [`repos/${repository}/git/tags/${d}`]: { object: { sha: b, type: "commit" } } }, /already exists at another commit/],
    [{ ...annotated, [`repos/${repository}/git/tags/${d}`]: { object: { sha: a, type: "tree" } } }, /does not point at a commit/],
    [{ ...base, [runsPath(a)]: { workflow_runs: [] } }, /no Verify run exists/],
    [{ ...base, [runsPath(a)]: { workflow_runs: [run(a, "release/1.2.3", "completed", "failure")] } }, /did not succeed/],
    [{ ...base, [runsPath(a)]: { workflow_runs: [run(a, "release/9.9.9", "completed", "success")] } }, /no Verify run exists/],
    // No release until database_isolation is green on the release branch (#696): there is no override.
    [{ ...base, [integrationPath(a)]: { workflow_runs: [] } }, /no Integration run exists for this exact commit on release\/1\.2\.3/],
    [{ ...base, [integrationPath(a)]: { workflow_runs: [run(a, "dev", "completed", "success", undefined, 40)] } }, /no Integration run exists/],
    [{ ...base, [integrationPath(a)]: { workflow_runs: [run(b, "release/1.2.3", "completed", "success", undefined, 40)] } }, /no Integration run exists/],
    [{ ...base, [integrationPath(a)]: { workflow_runs: [{ ...run(a, "release/1.2.3", "completed", "success", undefined, 40), event: "workflow_dispatch" }] } }, /no Integration run exists/],
    [{ ...base, [jobsPath(40)]: isolation("completed", "success", "database_isolation (copy)") }, /has no database_isolation job/],
    [{ ...base, [jobsPath(40)]: { jobs: [] } }, /has no database_isolation job/],
    [{ ...base, [jobsPath(40)]: isolation("in_progress", null) }, /database_isolation has not finished/],
    [{ ...base, [jobsPath(40)]: isolation("queued", null) }, /database_isolation has not finished/],
    ...["failure", "cancelled", "skipped", "timed_out", null].map(conclusion => [{ ...base, [jobsPath(40)]: isolation("completed", conclusion) }, /database_isolation did not succeed/]),
    // The newest run decides, in either listing order: an older green run does not outlive a later red one.
    ...[[40, 41], [41, 40]].map(order => [{ ...base,
      [integrationPath(a)]: { workflow_runs: order.map(id => run(a, "release/1.2.3", "completed", "success", id === 41 ? "2026-12-11T00:00:00Z" : "2026-12-10T00:00:00Z", id)) },
      [jobsPath(41)]: isolation("completed", "failure") }, /database_isolation did not succeed/]),
  ]) {
    const attempt = none(routes);
    refused(attempt.call, pattern);
    assert.equal(attempt.recorded.writes.length, 0, "a refused tag must create nothing");
  }
  refused(() => tagRelease({ version: "1.2", repository, defaultBranch, gh: fake(base).gh }), /version must be/);
  // Green isolation on dev is not green isolation on the release branch, even for the same commit.
  refused(() => tagRelease({ version: "1.2.3", repository, defaultBranch, gh: fake({ ...base, [runsPath(a)]: { workflow_runs: [run(a, "dev", "completed", "success")] }, [integrationPath(a)]: { workflow_runs: [run(a, "dev", "completed", "success", undefined, 40)] } }).gh }), /no Integration run exists/);
  // A lookup that fails is an error, never a pass.
  const { [jobsPath(40)]: _jobs, ...noJobs } = base;
  assert.throws(() => tagRelease({ version: "1.2.3", repository, defaultBranch, gh: fake(noJobs).gh }), error => !(error instanceof Refusal));
}

// --- deploy_rag_beta: only a commit whose Verify run on dev is green ------------------------------
{
  const base = { [runsPath(a)]: { workflow_runs: [run(a, "dev", "completed", "success")] } };
  const deploy = (routes, commit = a) => requireDeployable({ commit, repository, defaultBranch, gh: fake(routes).gh });
  assert.match(deploy(base), /Verify run for a{40} on dev succeeded/);
  refused(() => deploy({ [runsPath(a)]: { workflow_runs: [] } }), /no Verify run exists/);
  refused(() => deploy({ [runsPath(a)]: { workflow_runs: [run(a, "dev", "in_progress", null)] } }), /has not finished/);
  refused(() => deploy({ [runsPath(a)]: { workflow_runs: [run(a, "dev", "completed", "failure")] } }), /did not succeed/);
  refused(() => deploy({ [runsPath(a)]: { workflow_runs: [run(a, "release/1.2.3", "completed", "success")] } }), /no Verify run exists/);
  for (const commit of [undefined, "", a.slice(0, 7)]) refused(() => requireDeployable({ commit, repository, defaultBranch, gh: fake(base).gh }), /full 40-character SHA/);
}

// --- release_merge_back: the released commit, not a branch name (#658) ---------------------------
{
  const pulls = `repos/${repository}/pulls?state=closed&base=dev&head=example:merge-back/1.2.3&per_page=100`;
  const pull = (extra = {}) => ({ number: 12, merged_at: "2026-12-10T00:00:00Z", base: { ref: "dev" }, head: { ref: "merge-back/1.2.3", sha: b, repo: { full_name: repository } }, ...extra });
  const base = { [matching("tags/v1.2.3")]: refs(["tags/v1.2.3", a]), [compare(a, "dev")]: { status: "diverged" }, [pulls]: [pull()], [compare(a, b)]: { status: "ahead" } };
  const check = routes => mergeBack({ version: "1.2.3", repository, defaultBranch, gh: fake(routes).gh });
  assert.match(check({ ...base, [compare(a, "dev")]: { status: "ahead" } }), /released commit is in dev/);
  assert.match(check({ ...base, [compare(a, "dev")]: { status: "identical" } }), /released commit is in dev/);
  assert.match(check(base), /pull request #12 from merge-back\/1\.2\.3 carried the released commit into dev/);
  // A pull request whose head is exactly the released commit.
  assert.match(check({ ...base, [pulls]: [pull({ head: { ref: "merge-back/1.2.3", sha: a, repo: { full_name: repository } } })], [compare(a, a)]: { status: "identical" } }), /#12/);
  // Several candidates: the one that carries the commit is found.
  assert.match(check({ ...base, [pulls]: [pull({ number: 11, head: { ref: "merge-back/1.2.3", sha: c, repo: { full_name: repository } } }), pull()], [compare(a, c)]: { status: "diverged" } }), /#12/);
  for (const [routes, pattern] of [
    [{ ...base, [matching("tags/v1.2.3")]: [] }, /tag v1\.2\.3 does not exist/],
    [{ ...base, [pulls]: [] }, /no merged pull request/],
    // Right name, wrong content: the head does not contain what was released.
    [{ ...base, [compare(a, b)]: { status: "diverged" } }, /no merged pull request/],
    [{ ...base, [compare(a, b)]: { status: "behind" } }, /no merged pull request/],
    [{ ...base, [pulls]: [pull({ merged_at: null })] }, /no merged pull request/],
    [{ ...base, [pulls]: [pull({ base: { ref: "main" } })] }, /no merged pull request/],
    [{ ...base, [pulls]: [pull({ head: { ref: "merge-back/1.2.3", sha: b, repo: { full_name: "stranger/repo" } } })] }, /no merged pull request/],
    [{ ...base, [pulls]: [pull({ head: { ref: "merge-back/1.2.3", sha: b, repo: null } })] }, /no merged pull request/],
    [{ ...base, [pulls]: [pull({ head: { ref: "merge-back/1.2.30", sha: b, repo: { full_name: repository } } })] }, /no merged pull request/],
    [{ ...base, [pulls]: [pull({ head: { ref: "merge-back/1.2.3", sha: "b", repo: { full_name: repository } } })] }, /no merged pull request/],
  ]) refused(() => check(routes), pattern);
  const recorded = fake(base);
  mergeBack({ version: "1.2.3", repository, defaultBranch, gh: recorded.gh });
  assert.equal(recorded.writes.length, 0);
}

// --- environment_guard: an Environment must exist, limited to its branches, before a job names it --
{
  const environment = name => `repos/${repository}/environments/${name}`;
  const policies = name => `${environment(name)}/deployment-branch-policies?per_page=100`;
  const limit = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
  const listed = (...names) => ({ total_count: names.length, branch_policies: names.map(name => ({ name, type: "branch" })) });
  const reviewer = { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "example" } }] };
  const settings = {
    "release-automation": [{ ...limit, can_admins_bypass: true, protection_rules: [{ type: "branch_policy" }] }, listed("dev")],
    "beta-atc-rag": [{ ...limit, can_admins_bypass: true, protection_rules: [{ type: "branch_policy" }] }, listed("dev")],
    production: [{ ...limit, can_admins_bypass: false, protection_rules: [reviewer, { type: "branch_policy" }] }, listed("release/*", "dev")],
  };
  const routes = (name, [env, list] = settings[name]) => ({ [environment(name)]: env, [policies(name)]: list });
  const guard = (action, given) => requireEnvironment({ action, repository, gh: fake(given).gh });
  // As the three are set on the real repository (read back on 2026-12-10).
  for (const [action, name] of [["create_release_branch", "release-automation"], ["release_token_expiry", "release-automation"], ["deploy_rag_beta", "beta-atc-rag"], ["inngest_sync", "production"]]) {
    assert.match(guard(action, routes(name)), new RegExp(`${name} exists and has its protection`));
    refused(() => guard(action, {}), new RegExp(`${name} does not exist or cannot be read`));
    const [env, list] = settings[name];
    // Unreadable branch list; "protected branches" instead of named ones; no limit at all.
    refused(() => guard(action, { [environment(name)]: env }), /does not exist or cannot be read/);
    for (const deployment_branch_policy of [null, undefined, { protected_branches: true, custom_branch_policies: false }, { protected_branches: true, custom_branch_policies: true },
      { protected_branches: false, custom_branch_policies: false }, { custom_branch_policies: true }, { protected_branches: false, custom_branch_policies: "true" }]) {
      refused(() => guard(action, routes(name, [{ ...env, deployment_branch_policy }, list])), /not limited to named branches/);
    }
    // The named branches must be exactly the expected ones: none missing, none extra, no tag rule, no near-miss.
    const expected = list.branch_policies.map(policy => policy.name);
    for (const wrong of [listed(), listed(...expected, "main"), listed(...expected.slice(1)), listed(...expected.map(branch => `${branch}*`)), listed("*"),
      { total_count: expected.length, branch_policies: expected.map(branch => ({ name: branch, type: "tag" })) },
      { total_count: expected.length + 1, branch_policies: list.branch_policies }, {}]) {
      refused(() => guard(action, routes(name, [env, wrong])), /must admit exactly the branches/);
    }
  }
  // production also needs the owner's approval, which administrators cannot skip.
  const [production, productionBranches] = settings.production;
  for (const protection_rules of [[{ type: "branch_policy" }], [], undefined, [{ type: "required_reviewers", reviewers: [] }], [{ type: "wait_timer", wait_timer: 5 }],
    [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "stranger" } }] }],
    [{ type: "required_reviewers", reviewers: [{ type: "Team", reviewer: { slug: "example" } }] }]]) {
    refused(() => guard("inngest_sync", routes("production", [{ ...production, protection_rules }, productionBranches])), /does not require example's approval/);
  }
  for (const can_admins_bypass of [true, undefined, null, "false"]) refused(() => guard("inngest_sync", routes("production", [{ ...production, can_admins_bypass }, productionBranches])), /lets administrators skip its approval/);
  // A reviewer does not stand in for the branch limit.
  refused(() => guard("inngest_sync", routes("production", [{ ...production, deployment_branch_policy: null }, productionBranches])), /not limited to named branches/);
  // The guard writes nothing, and asks only about the Environment it needs.
  const recorded = fake(routes("release-automation"));
  requireEnvironment({ action: "create_release_branch", repository, gh: recorded.gh });
  assert.deepEqual(recorded.reads, [environment("release-automation"), policies("release-automation")]);
  assert.equal(recorded.writes.length, 0);
  for (const action of ["tag_release", "release_merge_back"]) assert.match(guard(action, {}), /uses no Environment/);
  for (const action of [undefined, "", "deploy_production", "constructor", "toString"]) refused(() => guard(action, {}), /unknown action/);
  refused(() => requireEnvironment({ action: "inngest_sync", repository: "x", gh: fake({}).gh }), /repository name/);
}

// --- release.yaml: by hand only, default branch only, each credential on one step ----------------
{
  const workflow = readFileSync(path.join(root, ".github/workflows/release.yaml"), "utf8").split("\n").filter(line => !/^\s*#/.test(line)).join("\n");
  const actions = ["create_release_branch", "tag_release", "release_merge_back", "inngest_sync", "deploy_rag_beta"];
  const triggers = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:"));
  assert.match(triggers, /^\non:\n  workflow_dispatch:\n    inputs:\n      action:\n/);
  assert.doesNotMatch(workflow, /pull_request|workflow_run|issue_comment|schedule:|\bpush:|repository_dispatch|workflow_call/, "a release step starts by hand and no other way");
  assert.ok(triggers.includes(`        type: choice\n        options:\n${actions.map(action => `          - ${action}\n`).join("")}`));
  assert.match(workflow, /\npermissions:\n  contents: read\n\nconcurrency:\n  group: release-\$\{\{ inputs\.action \}\}-\$\{\{ inputs\.version \}\}\n  cancel-in-progress: false\n/);
  const job = name => workflow.slice(workflow.indexOf(`\n  ${name}:\n`) + 1).split(/\n  (?=[a-z_]+:\n)/)[0];
  assert.deepEqual([...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^  ([a-z_]+):$/gm)].map(match => match[1]), ["refuse_other_branch", "environment_guard", ...actions]);
  // Started anywhere else, every job below would be skipped and the run would look green.
  assert.equal(job("refuse_other_branch"), `  refuse_other_branch:\n    if: github.ref_name != github.event.repository.default_branch\n    runs-on: ubuntu-latest\n    timeout-minutes: 1\n    steps:\n      - run: 'echo "ERROR: the release workflow runs from the default branch only; start it from there." >&2; exit 1'\n`);
  // An input reaches a script through the environment only: inside `run:` it would be shell text.
  for (const line of workflow.split("\n").filter(line => /^\s+run: /.test(line))) assert.doesNotMatch(line, /\$\{\{/, line);
  assert.doesNotMatch(workflow, /run: \|/, "every step here is one command");
  const guard = job("environment_guard");
  assert.match(guard, /^    if: github\.ref_name == github\.event\.repository\.default_branch$/m);
  assert.doesNotMatch(guard, /environment:|secrets\./, "the guard must name no Environment, or it would create the one it checks");
  assert.ok(guard.includes("          RELEASE_ACTION: ${{ inputs.action }}\n        run: node ci/github/release.mjs require-environment"));
  // [Environment, job permissions, stored secrets, the command]
  const expected = {
    create_release_branch: ["release-automation", "contents: read, actions: read", ["RELEASE_TOKEN"], "node ci/github/release.mjs push-branch"],
    tag_release: [null, "contents: write, actions: read", [], "node ci/github/release.mjs tag"],
    release_merge_back: [null, "contents: read, pull-requests: read", [], "node ci/github/release.mjs merge-back"],
    inngest_sync: ["production", null, ["INNGEST_API_KEY"], "ci/gitlab/inngest-sync.sh"],
    deploy_rag_beta: ["beta-atc-rag", null, ["VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_RAG_PROJECT_ID"], "ci/gitlab/deploy-rag-beta.sh"],
  };
  for (const action of actions) {
    const [environment, permissions, secrets, command] = expected[action], text = job(action);
    assert.ok(text.includes(`    needs: environment_guard\n    if: github.ref_name == github.event.repository.default_branch && inputs.action == '${action}'\n`), `${action}: default branch, its own choice, after the guard`);
    assert.equal(text.match(/^    environment: (.+)$/m)?.[1] ?? null, environment);
    if (environment) assert.doesNotMatch(environment, /\//);
    const granted = text.includes("    permissions:\n") ? [...text.slice(text.indexOf("    permissions:\n")).matchAll(/^      ([a-z-]+: (?:read|write))$/gm)].map(match => match[1]).join(", ") : null;
    assert.equal(granted, permissions, `${action}: token permissions`);
    assert.match(text, /persist-credentials: false/);
    assert.doesNotMatch(text, /persist-credentials: true|continue-on-error/);
    assert.deepEqual([...text.matchAll(/secrets\.([A-Z_]+)/g)].map(match => match[1]), secrets);
    const steps = text.slice(text.indexOf("    steps:\n")).split(/\n      - /);
    const holding = steps.filter(step => step.includes("secrets."));
    assert.equal(holding.length, secrets.length ? 1 : 0, `${action}: one step holds the secrets`);
    for (const secret of secrets) assert.ok(holding[0].includes(`          ${secret}: \${{ secrets.${secret} }}\n`));
    assert.ok((holding[0] ?? steps.at(-1)).trimEnd().endsWith(`run: ${command}`), `${action} runs ${command}`);
    // A step holds either the workflow's own token or a stored secret, never both.
    for (const step of steps) assert.ok(!(step.includes("github.token") && step.includes("secrets.")));
  }
  assert.equal(workflow.match(/contents: write/g).length, 1, "only tag_release may write, and only refs and releases");
  const create = job("create_release_branch");
  assert.ok(create.includes("      - id: check\n        env:\n          GH_TOKEN: ${{ github.token }}\n          RELEASE_VERSION: ${{ inputs.version }}\n          RELEASE_COMMIT: ${{ inputs.commit }}\n        run: node ci/github/release.mjs create-check\n      - if: steps.check.outputs.push == 'true'\n        env:\n          RELEASE_TOKEN: ${{ secrets.RELEASE_TOKEN }}\n          RELEASE_VERSION: ${{ inputs.version }}\n          RELEASE_SHA: ${{ steps.check.outputs.sha }}\n"), "the push uses the commit the check approved");
  assert.match(create, /fetch-depth: 0/, "the push needs the commit's objects");
  // As on GitLab, the RAG beta deploys only a commit whose checks passed. The check runs in the
  // guard, which deploy_rag_beta needs: that job's container has no `gh` (sandbox run 48566456697).
  assert.ok(guard.endsWith("        run: node ci/github/release.mjs require-environment\n      - if: inputs.action == 'deploy_rag_beta'\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: node ci/github/release.mjs require-green-verify\n"), "deploy_rag_beta waits on a green Verify run for its commit");
  assert.doesNotMatch(job("deploy_rag_beta"), /release\.mjs|GH_TOKEN|github\.token/);
  for (const name of ["inngest_sync", "deploy_rag_beta"]) assert.ok(job(name).includes("\n    container: "), `${name} runs in a container without gh: a release.mjs step there cannot work`);
  for (const name of ["inngest_sync", "deploy_rag_beta"]) assert.ok(job(name).includes(`      - uses: ./.github/actions/setup-job\n        with:\n          job: ${name}\n`));
  assert.doesNotMatch(workflow, /deploy-production|deploy-staging|vercel[^\n]*--prod|refs\/heads\/main|\bmain\b/, "part 1 deploys nothing to production and never moves main");
  // The scripts these jobs run are GitLab's, unchanged; they refuse a missing value themselves.
  assert.match(readFileSync(path.join(root, "ci/gitlab/inngest-sync.sh"), "utf8"), /require-vars\.sh INNGEST_API_KEY INNGEST_SERVE_URL/);
  assert.match(readFileSync(path.join(root, "ci/gitlab/deploy-rag-beta.sh"), "utf8"), /ATC_VERCEL_CLI_VERSION VERCEL_TOKEN VERCEL_ORG_ID \\\n  VERCEL_RAG_PROJECT_ID RAG_BETA_HEALTH_URL/);
  // A push with the release token is an ordinary push: both workflows that must run on the new branch listen for it.
  for (const file of ["verify.yaml", "integration.yaml"]) assert.ok(readFileSync(path.join(root, ".github/workflows", file), "utf8").includes('  push:\n    branches:\n      - dev\n      - "release/[0-9]+.[0-9]+.[0-9]+"\n'), file);
}

// --- the command line: a refusal is one sentence, and nothing else leaks ------------------------
{
  const temp = mkdtempSync(path.join(tmpdir(), "atc-release-cli-"));
  try {
    const output = path.join(temp, "output");
    writeFileSync(output, "");
    writeFileSync(path.join(temp, "gh"), "#!/bin/sh\necho 'gh: secret-looking detail' >&2\nexit 1\n", { mode: 0o755 });
    const cli = (step, env) => spawnSync(process.execPath, [path.join(root, "ci/github/release.mjs"), step], { encoding: "utf8", env: { PATH: `${temp}:${process.env.PATH}`, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: repository, ATC_DEFAULT_BRANCH: "dev", ...env } });
    const bad = cli("create-check", { RELEASE_VERSION: "1.2", GITHUB_SHA: a });
    assert.equal(bad.status, 1);
    assert.equal(bad.stderr, "ERROR: refused: the version must be x.y.z, digits only, with no leading zeros.\n");
    const noToken = cli("push-branch", { RELEASE_VERSION: "1.2.3", RELEASE_SHA: a });
    assert.equal(noToken.status, 1);
    assert.match(noToken.stderr, /^ERROR: refused: RELEASE_TOKEN is not set/);
    // A lookup that fails is a failure, with no output written for a later step to act on.
    const failed = cli("create-check", { RELEASE_VERSION: "1.2.3", GITHUB_SHA: a });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /ERROR: create-check could not finish/);
    assert.equal(readFileSync(output, "utf8"), "");
    assert.equal(cli("deploy-production", {}).status, 1);
    assert.equal(cli("require-environment", { RELEASE_ACTION: "create_release_branch" }).status, 1, "an unreadable Environment is not a pass");
    const unverified = cli("require-green-verify", { GITHUB_SHA: a });
    assert.equal(unverified.status, 1, "an unreadable Verify run is not a pass");
    assert.match(unverified.stderr, /ERROR: require-green-verify could not finish \(Error, exit 1\)/);
    // A missing `gh` says so, by its error code only.
    const noGh = spawnSync(process.execPath, [path.join(root, "ci/github/release.mjs"), "require-green-verify"], { encoding: "utf8", env: { PATH: path.join(temp, "no-tools"), GITHUB_REPOSITORY: repository, ATC_DEFAULT_BRANCH: "dev", GITHUB_SHA: a } });
    assert.equal(noGh.stderr, "ERROR: require-green-verify could not finish (Error ENOENT); see the output above.\n");
    assert.match(cli("require-green-verify", { GITHUB_SHA: "" }).stderr, /^ERROR: refused: the commit must be a full 40-character SHA\.\n$/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

// --- token expiry: warn in time, and never pass on a token that cannot be judged ----------------
{
  const now = Date.parse("2026-12-10T12:00:00Z"), token = "github_pat_FIXTURE0123456789";
  const answer = (status, expiry) => async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/example/repo");
    assert.equal(options.headers.authorization, `Bearer ${token}`);
    return { status, headers: { get: name => (name === "github-authentication-token-expiration" ? expiry ?? null : null) } };
  };
  const check = (status, expiry, extra = {}) => checkExpiry({ token, repository, now, fetch: answer(status, expiry), ...extra });
  assert.equal(await check(200, "2027-03-10 12:00:00 UTC"), "the release token expires on 2027-03-10, in 90 days");
  assert.equal(await check(200, "2026-12-31 12:00:00 UTC"), `the release token expires on 2026-12-31, in ${warnDays} days`);
  assert.match(await check(200, "2027-03-10 05:00:00 -0700"), /2027-03-10, in 90 days/);
  for (const [status, expiry, pattern] of [
    [200, "2026-12-31 11:59:59 UTC", /expires on 2026-12-31, in 20 day\(s\): renew it/],
    [200, "2026-12-11 12:00:00 UTC", /in 1 day\(s\)/],
    [200, "2026-12-01 00:00:00 UTC", /in 0 day\(s\)/],
    [401, null, /rejects the release token/],
    [401, "2027-03-10 12:00:00 UTC", /rejects the release token/],
    [403, "2027-03-10 12:00:00 UTC", /cannot read this repository \(HTTP 403\)/],
    [404, "2027-03-10 12:00:00 UTC", /HTTP 404/],
    [200, null, /reports no expiry/],
    [200, "", /reports no expiry/],
    [200, "next year", /could not be read/],
    [200, "2027-03-10", /could not be read/],
    [200, "2027-13-45 99:00:00 UTC", /could not be read/],
  ]) await assert.rejects(check(status, expiry), error => pattern.test(error.message) && !error.message.includes(token), String(pattern));
  await assert.rejects(check(200, "2027-03-10 12:00:00 UTC", { token: "" }), /RELEASE_TOKEN is not set/);
  await assert.rejects(check(200, "2027-03-10 12:00:00 UTC", { repository: "x" }), /repository name/);
  await assert.rejects(checkExpiry({ token, repository, now, fetch: async () => { throw new Error(`connect failed with ${token}`); } }), error => error.message === "GitHub could not be reached");
  const cli = spawnSync(process.execPath, [path.join(root, "ci/github/token-expiry.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_REPOSITORY: repository } });
  assert.equal(cli.status, 1);
  assert.equal(cli.stderr, "ERROR: RELEASE_TOKEN is not set.\n");
}
console.log("OK: release — branch creation, token push, tag, merge-back, Environment guard, the release workflow and the token-expiry check.");
