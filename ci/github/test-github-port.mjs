// Tests for the GitHub-only parts of the port. Each case names the failure it exists to prevent.
// Run: node ci/github/test-github-port.mjs
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { classify } from "./classify.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(path.join(tmpdir(), "atc-github-port-"));
const ci = readFileSync(path.join(root, ".gitlab-ci.yml"), "utf8");

try {
  // --- protected paths: a change to the live gate scripts must need the operator (#673, #679) ------
  // Unlisted, a pull request could rewrite the gate that judges it, or the filter that decides
  // whose comments count as audit markers, with no approval step at all.
  {
    const repo = path.join(tmp, "protected");
    const git = (...args) => execFileSync("git", ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", ...args], { cwd: repo, encoding: "utf8" }).trim();
    const owners = readFileSync(path.join(root, ".gitlab/CODEOWNERS"), "utf8");
    const listed = owners.split("\n").filter((line) => line.startsWith("/")).map((line) => line.split(" ")[0].slice(1));
    for (const file of listed) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), "fixture\n");
    }
    writeFileSync(path.join(repo, ".gitlab/CODEOWNERS"), owners);
    for (const file of ["check-protected-paths.sh", "assert-git-metadata.sh"]) cpSync(path.join(root, "ci/gitlab", file), path.join(repo, "ci/gitlab", file));
    git("init", "-q", "-b", "feature/gate"); git("add", "-A"); git("commit", "-qm", "Base");
    const base = git("rev-parse", "HEAD");
    const check = () => spawnSync("bash", ["ci/gitlab/check-protected-paths.sh"], { cwd: repo, encoding: "utf8",
      env: { PATH: process.env.PATH, CI_MERGE_REQUEST_DIFF_BASE_SHA: base, CI_COMMIT_SHA: git("rev-parse", "HEAD") } });
    for (const file of ["ci/github/verify-audit-markers.sh", "ci/github/pr-notes.sh", "ci/github/post-audit-comment.sh", "scripts/post-audit-comment.sh", "ci/github/classify.mjs"]) {
      writeFileSync(path.join(repo, file), "changed\n");
      git("commit", "-qam", `Change ${file}`);
      const refused = check();
      assert.equal(refused.status, 1, `${file} changed without operator approval must fail the gate`);
      assert.ok(refused.stderr.includes(`${file} is operator-protected`), refused.stderr);
      git("commit", "-q", "--allow-empty", "-m", `Approve\n\nOperator-Approved-Path: ${file} ${git("rev-parse", `HEAD:${file}`)}`);
      assert.equal(check().status, 0, `${file} with its approval line must pass`);
    }
  }
  // --- classify: a skipped job reports as passing, so a wrong "false" is an untested merge ----
  // Document names are assembled, not written out: they are classifier inputs here, never read,
  // and classification_guard records any code file holding a quoted document path as its reader.
  const md = (stem) => `${stem}.md`;
  assert.deepEqual(classify(ci, [md("docs/runbooks/x"), md("SESSION")]), { code: false, unit: false, memory: false, deps: false });
  assert.deepEqual(classify(ci, ["apps/main/src/a.ts"]), { code: true, unit: true, memory: false, deps: false });
  assert.deepEqual(classify(ci, ["apps/main/.env.example"]).code, true, "dotfiles under a code tree are code");
  assert.deepEqual(classify(ci, [md(".claude/agents/x")]), { code: false, unit: true, memory: false, deps: false }, "agent trees still need unit_tests");
  assert.deepEqual(classify(ci, [md("MEMORY")]), { code: false, unit: false, memory: true, deps: false });
  assert.deepEqual(classify(ci, [md("docs/a"), "pnpm-lock.yaml"]), { code: true, unit: true, memory: false, deps: true }, "one code path in a mostly-doc diff runs everything");
  assert.equal(classify(ci, [".github/workflows/verify.yaml"]).code, true, "the workflow is code");
  assert.equal(classify(ci, ["ci/github/env.sh"]).code, true, "the port's helpers are code");
  assert.throws(() => classify(ci, []), /Empty diff/, "an empty diff must not read as doc-only");
  assert.throws(() => classify("stages: []\n", ["apps/a.ts"]), /allowlist/, "a pipeline file without the allowlists must not classify");
  // A glob this model cannot match, or an item it cannot parse, must stop the classifier. Matched
  // as literal text or left out, it would match nothing and the heavy jobs would be skipped.
  const rulesAt = ci.indexOf(".code_change_rules:");
  const firstGlob = ci.slice(rulesAt).match(/^\s+- "(.+)"$/m)[1];
  const withFirstGlob = (item) => ci.slice(0, rulesAt) + ci.slice(rulesAt).replace(`- "${firstGlob}"`, `- ${item}`);
  assert.throws(() => classify(withFirstGlob('"apps/{main,rag}/**/*"'), ["apps/a.ts"]), /Unsupported glob syntax/);
  assert.throws(() => classify(withFirstGlob(`'${firstGlob}'`), ["apps/a.ts"]), /Unparsed allowlist item/);
  // The command-line wrapper turns every failure into "run everything".
  const cli = (...args) => execFileSync("node", [path.join(root, "ci/github/classify.mjs"), ...args], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(cli("not-a-sha", "also-not"), "code=true\nunit=true\nmemory=true\ndeps=true\n");
  assert.equal(cli("--all"), "code=true\nunit=true\nmemory=false\ndeps=false\n", "a push runs the heavy jobs and none of the pull-request-only ones");

  // --- verify: the one required check sees only the jobs it names ----
  // A job added without a `needs` entry could fail while `verify` passes.
  const workflow = readFileSync(path.join(root, ".github/workflows/verify.yaml"), "utf8");
  const jobs = [...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^ {2}([a-z0-9_]+):$/gm)].map((m) => m[1]);
  const gate = workflow.slice(workflow.indexOf("\n  verify:\n"));
  const needs = [...gate.slice(gate.indexOf("    needs:"), gate.indexOf("    runs-on:")).matchAll(/^ {6}- ([a-z0-9_]+)$/gm)].map((m) => m[1]);
  assert.ok(jobs.length > 10 && jobs.at(-1) === "verify", "expected the job list, ending in verify");
  assert.deepEqual([...needs].sort(), jobs.filter((j) => j !== "verify").sort(), "verify must need every other job");
  assert.match(gate, /if: always\(\)/, "verify must run when a job it needs failed, or a failure reads as a missing check");
  // GitHub registers every file in .github/workflows/; a pre-2026-10 *.yml there would run without its secrets (#674).
  assert.deepEqual(readdirSync(path.join(root, ".github/workflows")).filter((name) => name.endsWith(".yml")), [], "legacy workflows live in ci/legacy-github-workflows/");

  // --- pr-notes: the repository is public, so a visitor's comment must never reach the checker ----
  const hash = "a".repeat(64), head = "b".repeat(40);
  const marker = `<!-- prepr-audit:v1 diff:${hash} head:${head} must-fix:0 -->\n**Status**: clean`;
  const stamp = "2026-12-08T00:00:00Z";
  const comment = (id, author_association, body) => ({ id, author_association, body, created_at: stamp, updated_at: stamp });
  let pages = [];
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    const page = Number(new URL(req.url, "http://x").searchParams.get("page"));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(pages[page - 1] ?? []));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const api = `http://127.0.0.1:${server.address().port}`;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: "test-token" };
  const notes = path.join(tmp, "notes.ndjson");
  const fetchNotes = () => run("bash", ["ci/github/pr-notes.sh", api, "o/r", "7", notes], { cwd: root, env });
  const check = required => run("node", ["ci/gitlab/check-audit-notes.mjs", notes, hash, head, required], { cwd: root }).then(() => "pass", e => e.stderr);
  try {
    pages = [[comment(1, "NONE", marker), comment(2, "CONTRIBUTOR", marker), comment(3, "FIRST_TIME_CONTRIBUTOR", marker)]];
    await fetchNotes();
    assert.match(await check("prepr-audit:v1"), /missing exact-diff\/head/, "a marker from an account that is neither owner nor collaborator must not satisfy the gate");
    assert.equal(seen[0].url, "/repos/o/r/issues/7/comments?per_page=100&page=1");
    assert.equal(seen[0].auth, "Bearer test-token");

    // MEMBER is organization membership, which can be read-only: it is not trusted either.
    pages = [[comment(1, "MEMBER", marker)]];
    await fetchNotes();
    assert.match(await check("prepr-audit:v1"), /missing exact-diff\/head/);

    pages = [[comment(1, "OWNER", marker)]];
    await fetchNotes();
    assert.equal(await check("prepr-audit:v1"), "pass", "the owner's marker satisfies the gate");

    const blocking = `<!-- prepr-audit:v1 diff:${hash} head:${head} must-fix:1 -->\n**Status**: 1 must-fix\n- 🚨 finding`;
    const dismissal = "<!-- audit-dismiss:v1 note:1 finding:1 -->\nReason: false positive: not a real finding at all";
    pages = [[comment(1, "COLLABORATOR", blocking), comment(2, "NONE", dismissal)]];
    await fetchNotes();
    assert.match(await check("prepr-audit:v1"), /neither fixed nor dismissed/, "a visitor must not be able to dismiss a finding");
    pages = [[comment(1, "COLLABORATOR", blocking), comment(2, "OWNER", dismissal)]];
    await fetchNotes();
    assert.equal(await check("prepr-audit:v1"), "pass");

    // Pagination: a full first page means there may be a second, and the marker can be on it.
    pages = [Array.from({ length: 100 }, (_, i) => comment(i + 10, "OWNER", "chatter")), [comment(1, "OWNER", marker)]];
    await fetchNotes();
    assert.equal(await check("prepr-audit:v1"), "pass", "a marker on the second page is found");

    pages = [{ message: "Bad credentials" }];
    await assert.rejects(fetchNotes(), "an API error object must fail the fetch, not read as zero comments");
  } finally {
    server.close();
  }

  // --- env.sh: the helpers trust CI_* blindly, so the mapping is where a wrong event gets in ----
  const envFile = path.join(tmp, "github-env");
  const mapped = async extra => {
    writeFileSync(envFile, "");
    await run("bash", ["ci/github/env.sh", "typecheck"], { cwd: root, env: {
      PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_ENV: envFile, GITHUB_SHA: "c".repeat(40), GITHUB_REPOSITORY_ID: "42",
      GITHUB_REPOSITORY: "o/r", GITHUB_WORKSPACE: root, GITHUB_SERVER_URL: "https://github.com", ATC_CHECK_RUN_ID: "77",
      ATC_DEFAULT_BRANCH: "dev", GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "dev", ...extra } });
    return Object.fromEntries(readFileSync(envFile, "utf8").trim().split("\n").map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  };
  const push = await mapped({ GITHUB_EVENT_NAME: "push", GITHUB_REF_PROTECTED: "true" });
  assert.equal(push.CI_PIPELINE_SOURCE, "push");
  assert.equal(push.CI_COMMIT_SHA, "c".repeat(40));
  assert.equal(push.CI_COMMIT_BRANCH, "dev");
  assert.equal(push.CI_COMMIT_REF_PROTECTED, "true");
  assert.equal((await mapped({ GITHUB_EVENT_NAME: "push" })).CI_COMMIT_REF_PROTECTED, "false", "protection is never assumed");
  // Two jobs of one run that shared a job id would name their containers and receipts alike.
  assert.equal(push.CI_JOB_ID, "77", "the job id is the job's own check run, not the run");
  for (const id of ["", "run-9", "0"]) {
    await assert.rejects(mapped({ GITHUB_EVENT_NAME: "push", ATC_CHECK_RUN_ID: id }), /check run id is missing/, "a missing job id must stop the job, not fall back to a shared one");
  }
  assert.equal((await mapped({ GITHUB_EVENT_NAME: "workflow_dispatch" })).CI_PIPELINE_SOURCE, "web");
  // A pull request binds to its own head, not GitHub's merge commit, and its diff base is the
  // merge base with the target: the audit publisher derives the same two values.
  const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const pr = await mapped({ GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "dev", GITHUB_HEAD_REF: "feature/x", ATC_PR_NUMBER: "7", ATC_PR_HEAD_SHA: headSha, GITHUB_REF_PROTECTED: "true" });
  assert.equal(pr.CI_PIPELINE_SOURCE, "merge_request_event");
  assert.equal(pr.CI_COMMIT_SHA, headSha, "not GITHUB_SHA, which is the synthetic merge commit");
  assert.equal(pr.CI_MERGE_REQUEST_DIFF_BASE_SHA, execFileSync("git", ["merge-base", "refs/remotes/origin/dev", headSha], { cwd: root, encoding: "utf8" }).trim());
  assert.equal(pr.CI_MERGE_REQUEST_IID, "7");
  assert.equal(pr.CI_COMMIT_REF_PROTECTED, "false", "a pull request head is never a protected ref");
  await assert.rejects(mapped({ GITHUB_EVENT_NAME: "pull_request_target" }), /unreviewed GitHub event/, "pull_request_target runs with secrets on untrusted code; it must never map");
  await assert.rejects(mapped({ GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag" }), /only branch refs/);
  await assert.rejects(mapped({ GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "dev", GITHUB_HEAD_REF: "x", ATC_PR_NUMBER: "1", ATC_PR_HEAD_SHA: "short" }), /not a full Git SHA/);
  // A quoting slip in an inline node -e block is a parse error bash reports only when it reaches
  // that line: post-audit-comment.sh once posted its comment and then failed (PR #672).
  const helpers = readdirSync(path.join(root, "ci/github")).filter(name => name.endsWith(".sh"));
  assert.ok(helpers.includes("post-audit-comment.sh"));
  for (const script of helpers) {
    execFileSync("bash", ["-n", path.join(root, "ci/github", script)], { stdio: "pipe" });
  }

  // --- stage 2 (#664): hosted-runner differences in the integration workflow ---------------------
  // The resource containment proof is skipped only for a job on a GitHub-hosted runner that is not
  // also on GitLab; anywhere else, a self-hosted GitHub runner included, the real measurement
  // runs (and here fails, having nothing to measure).
  {
    const bounds = env => spawnSync("bash", ["ci/gitlab/e2e-resource-bounds.sh", "baseline"], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
    const hosted = bounds({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", GITLAB_CI: "false" });
    assert.equal(hosted.status, 0, hosted.stderr);
    assert.match(hosted.stdout, /^SKIP: baseline resource containment is not measured on a GitHub-hosted runner/);
    for (const env of [{ GITLAB_CI: "true" }, { GITLAB_CI: "true", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }, {},
      { GITHUB_ACTIONS: "TRUE", RUNNER_ENVIRONMENT: "github-hosted" }, { GITHUB_ACTIONS: "true" },
      { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }, { RUNNER_ENVIRONMENT: "github-hosted" }]) {
      const measured = bounds(env);
      assert.equal(measured.status, 1, `the containment proof must run under ${JSON.stringify(env)}`);
      assert.match(measured.stderr, /owned resource evidence rejected/);
      assert.doesNotMatch(measured.stdout, /SKIP/);
    }
    for (const args of [[], ["e2e"], ["baseline", "final"]]) {
      const usage = spawnSync("bash", ["ci/gitlab/e2e-resource-bounds.sh", ...args], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" } });
      assert.equal(usage.status, 2, "an unknown phase must not be skipped as if it had been measured");
    }
    const script = readFileSync(path.join(root, "ci/gitlab/e2e-local.sh"), "utf8");
    assert.equal(script.match(/e2e-resource-bounds\.sh (baseline|final)/g)?.length, 2);
    assert.doesNotMatch(script, /owned-resource-bounds\.mjs/, "e2e-local.sh must reach the proof only through the host check");
  }
  // The jobs still to come read Environment secrets, which a pull_request trigger would offer to
  // any fork; and a job-level DOCKER_HOST redirects the runner's own Docker client and breaks every step.
  {
    const workflow = readFileSync(path.join(root, ".github/workflows/integration.yaml"), "utf8").split("\n").filter(line => !/^\s*#/.test(line)).join("\n");
    const triggers = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:"));
    assert.match(triggers, /^\non:\n  push:\n    branches:\n      - dev\n      - "release\/\[0-9\]\+\.\[0-9\]\+\.\[0-9\]\+"\n$/, "integration.yaml may run on pushes to dev and release branches only");
    assert.doesNotMatch(workflow, /pull_request|workflow_run|issue_comment/);
    assert.doesNotMatch(workflow, /^\s*DOCKER_HOST:/m);
    const job = name => workflow.slice(workflow.indexOf(`\n  ${name}:\n`) + 1).split(/\n  (?=[a-z_]+:\n)/)[0];
    assert.match(job("e2e_local"), /^    environment: local-e2e$/m);
    assert.doesNotMatch(job("e2e_local"), /secrets\./, "e2e_local runs on placeholders; a stored secret here needs its own review");
    // database_isolation stores Stripe's test-mode values and nothing else; a fifth stored secret,
    // or one read by another job, needs its own review. Its probe calls every route as a signed-in
    // user, so a real Inngest or model key must never be offered to it: those are made in the job.
    const isolation = job("database_isolation");
    assert.match(isolation, /^    environment: isolation-tests$/m);
    assert.match(isolation, /^    runs-on: ubuntu-24\.04-arm$/m);
    const stored = ["NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "STRIPE_CONNECT_WEBHOOK_SECRET", "STRIPE_TEST_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"];
    assert.deepEqual([...isolation.matchAll(/^          ([A-Z_]+): \$\{\{ secrets\.([A-Z_]+) \}\}$/gm)].map(match => { assert.equal(match[1], match[2]); return match[1]; }).sort(), stored);
    // test_database_drift stores one address, for a login that can read catalogs and nothing else
    // (#685). It runs for the default branch only, RAG-only by an explicit request (#689), and the
    // script, not the workflow, decides what that request means.
    const drift = job("test_database_drift");
    assert.match(drift, /^    environment: test-drift$/m);
    assert.match(drift, /^    if: github\.ref_name == github\.event\.repository\.default_branch$/m);
    assert.match(drift, /^      CI_ENVIRONMENT_NAME: monitoring\/test-drift$/m);
    assert.match(drift, /^      ATC_TEST_DRIFT_TARGETS: rag$/m);
    assert.deepEqual([...drift.matchAll(/secrets\.([A-Z_]+)/g)].map(match => match[1]), ["SUPABASE_RAG_TEST_DB_URL"]);
    assert.ok(drift.includes("          SUPABASE_RAG_TEST_DB_URL: ${{ secrets.SUPABASE_RAG_TEST_DB_URL }}\n        run: |\n          ci/gitlab/require-vars.sh SUPABASE_RAG_TEST_DB_URL\n          ci/github/run-withheld.sh test_database_drift ci-receipts/test-drift.json ci/gitlab/test-drift.sh\n"), "what differs in the live database stays out of the public log");
    assert.doesNotMatch(drift, /SUPABASE_TEST_DB_URL|PROD_DB_URL|prepare-test-db|db:reset/, "the drift job reads one database and resets none");
    assert.equal(workflow.match(/secrets\./g).length, stored.length + 1);
    for (const [name, prefix] of [["ANTHROPIC_API_KEY", "sk-ant-"], ["OPENAI_API_KEY", "sk-"], ["INNGEST_SIGNING_KEY", "signkey-test-"], ["INNGEST_EVENT_KEY", ""]]) {
      assert.doesNotMatch(workflow, new RegExp(`secrets\\.${name}\\b`), `${name} must be made in the job, never stored`);
      assert.ok(isolation.includes(` ${name}:${prefix} `) || isolation.includes(` ${name}:${prefix};`), `${name} is generated per run`);
    }
    assert.match(isolation, /value=\$\{name#\*:\}\$\(openssl rand -hex 32\)\n            echo "::add-mask::\$value"\n            export "\$\{name%%:\*\}=\$value"\n/);
    assert.match(isolation, /openssl genpkey[^\n]+\n          echo "::add-mask::\$key"\n          export ATC_OWNED_GITHUB_APP_PRIVATE_KEY_B64=\$key\n/);
    assert.match(isolation, /\n          ci\/gitlab\/owned-isolation\.sh\n/);
  }
  // scheduled.yaml (#666): every job reads an Environment secret, so it must never run for a pull
  // request or off the default branch; a job whose credential is not stored yet runs on the timer
  // only when ATC_SCHEDULED_JOBS lists it; and a manual run of it fails on the missing value.
  {
    const workflow = readFileSync(path.join(root, ".github/workflows/scheduled.yaml"), "utf8").split("\n").filter(line => !/^\s*#/.test(line)).join("\n").replace(/ +# [^\n"]*$/gm, "");
    const triggers = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:"));
    const names = ["test_database_drift", "contract_canary", "prod_drift", "supabase_advisor", "release_token_expiry"];
    assert.equal(triggers, `\non:\n  schedule:\n    - cron: "0 8 * * *"\n    - cron: "0 9 * * *"\n    - cron: "0 9 * * 1"\n  workflow_dispatch:\n    inputs:\n      job:\n        description: The one job to run now\n        required: true\n        type: choice\n        options:\n${names.map(name => `          - ${name}\n`).join("")}`);
    assert.doesNotMatch(workflow, /pull_request|workflow_run|issue_comment|\bpush:/);
    assert.match(workflow, /\npermissions:\n  contents: read\n\ndefaults:/, "the workflow's token reads contents and nothing else");
    assert.equal(workflow.match(/^\s*permissions:/gm).length, 3, "only report_failure and release_token_guard may widen the token");
    const job = name => workflow.slice(workflow.indexOf(`\n  ${name}:\n`) + 1).split(/\n  (?=[a-z_]+:\n)/)[0];
    const jobNames = [...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^  ([a-z_]+):$/gm)].map(match => match[1]);
    assert.deepEqual(jobNames, ["schedule_gate", ...names.slice(0, -1), "release_token_guard", "release_token_expiry", "report_failure"]);
    // [environment, cron, gated by the variable, stored secrets, the script]
    const expected = {
      test_database_drift: ["test-drift", "0 8 * * *", false, ["SUPABASE_RAG_TEST_DB_URL"], "ci/gitlab/test-drift.sh"],
      contract_canary: ["contracts", "0 9 * * *", true, ["STRIPE_TEST_SECRET_KEY", "ANTHROPIC_API_KEY_TEST"], "pnpm tsx scripts/record-contracts.ts"],
      prod_drift: ["prod-drift", "0 8 * * *", true, ["SUPABASE_PROD_DB_URL", "SUPABASE_RAG_PROD_DB_URL"], "ci/gitlab/prod-drift.sh"],
      supabase_advisor: ["supabase-advisor", "0 9 * * 1", true, ["SUPABASE_ACCESS_TOKEN"], "pnpm tsx scripts/check-supabase-advisors.ts"],
      // Not a GitLab job: the release token (#665) must be renewed before it expires.
      release_token_expiry: ["release-automation", "0 8 * * *", true, ["RELEASE_TOKEN"], "node ci/github/token-expiry.mjs"],
    };
    for (const name of names) {
      const [environment, cron, gated, secrets, script] = expected[name], text = job(name);
      assert.match(text, new RegExp(`^    environment: ${environment}$`, "m"));
      assert.doesNotMatch(environment, /\//, "an Environment name with a slash breaks the tooling that stores its secrets");
      // A gated job reads the gate's validated answer, never the raw variable: `contains()` ignores
      // case and would let a misspelt name leave a job off in silence. The drift job waits on nothing.
      const gate = gated ? ` &&\n      needs.schedule_gate.outputs.${name} == 'true'` : "";
      // The token check names release-automation only after release_token_guard has checked its protection.
      const guarded = name === "release_token_expiry";
      const needsLine = guarded ? "    needs: [schedule_gate, release_token_guard]\n" : gated ? "    needs: schedule_gate\n" : "";
      const guardTerm = guarded ? "needs.release_token_guard.result == 'success' &&\n      " : "";
      assert.ok(text.includes(`${needsLine}    if: >-\n      ${gated ? "!cancelled() && " : ""}${guardTerm}github.ref_name == github.event.repository.default_branch &&\n      ((github.event_name == 'workflow_dispatch' && inputs.job == '${name}') ||\n      (github.event_name == 'schedule' && github.event.schedule == '${cron}'${gate}))\n`), `${name}: default branch only, its own choice or its own timer${gated ? ", and listed" : ""}`);
      assert.equal(/^    needs:/m.test(text), gated);
      assert.doesNotMatch(text, /vars\.[A-Z]/, "only schedule_gate reads the variable");
      assert.ok(triggers.includes(`- cron: "${cron}"\n`));
      // The token check runs one script of ours and needs no tool profile; it reports a missing token itself.
      const own = name === "release_token_expiry";
      assert.equal(text.includes(`      - uses: ./.github/actions/setup-job\n        with:\n          job: ${name}\n`), !own);
      assert.match(text, /persist-credentials: false/);
      assert.deepEqual([...text.matchAll(/secrets\.([A-Z_]+)/g)].map(match => match[1]), secrets, `${name} reads exactly its own secrets`);
      // Each secret reaches one step only, under its own name, and that step is the one that runs the script.
      const steps = text.slice(text.indexOf("    steps:\n")).split(/\n      - /).filter(step => step.includes("secrets."));
      assert.equal(steps.length, 1, `${name}: one step holds the secrets`);
      for (const secret of secrets) assert.ok(steps[0].includes(`          ${secret}: \${{ secrets.${secret} }}\n`));
      assert.ok(steps[0].includes(script), `${name} runs its GitLab namesake's command`);
      if (!own) assert.ok(steps[0].includes(`        run: |\n          ci/gitlab/require-vars.sh ${secrets.join(" ")}\n`), `${name} must fail on a missing credential before anything else`);
      assert.doesNotMatch(text, /continue-on-error|issues: write|GH_TOKEN|github\.token/);
    }
    assert.equal(workflow.match(/secrets\./g).length, 7);
    // The guard runs on the same conditions as the token check, names no Environment and holds no
    // secret; it only reads the Environment's settings with the workflow's own token.
    const guard = job("release_token_guard");
    assert.ok(guard.includes(`    needs: schedule_gate\n    if: >-\n      !cancelled() && github.ref_name == github.event.repository.default_branch &&\n      ((github.event_name == 'workflow_dispatch' && inputs.job == 'release_token_expiry') ||\n      (github.event_name == 'schedule' && github.event.schedule == '0 8 * * *' &&\n      needs.schedule_gate.outputs.release_token_expiry == 'true'))\n`));
    assert.ok(guard.includes("    permissions:\n      contents: read\n      actions: read\n"));
    assert.doesNotMatch(guard, /environment:|secrets\.|vars\./);
    assert.ok(guard.includes("          GH_TOKEN: ${{ github.token }}\n          RELEASE_ACTION: release_token_expiry\n        run: node ci/github/release.mjs require-environment\n"));
    assert.match(job("test_database_drift"), /^      CI_ENVIRONMENT_NAME: monitoring\/test-drift$/m);
    assert.match(job("test_database_drift"), /^      ATC_TEST_DRIFT_TARGETS: rag$/m);
    assert.match(job("contract_canary"), /\n      - run: node ci\/gitlab\/compare-contract-schemas\.mjs tests\/contracts\/fixtures-baseline tests\/contracts\/fixtures contract-drift\.txt\n/);
    assert.match(job("contract_canary"), /== sk_test_\* \|\| "\$STRIPE_TEST_SECRET_KEY" == rk_test_\* \]\] \|\| \{[^\n]+exit 1; \}\n/);
    // Public logs: what a check finds in a live database, or an advisor finding, stays on the
    // runner and is never uploaded. Only the contract canary prints its result (response shapes).
    assert.ok(job("test_database_drift").includes("\n          ci/github/run-withheld.sh test_database_drift ci-receipts/test-drift.json ci/gitlab/test-drift.sh\n"));
    assert.ok(job("prod_drift").includes("\n          ci/github/run-withheld.sh prod_drift ci-receipts/prod-drift-status.tsv ci/gitlab/prod-drift.sh\n"));
    assert.ok(job("supabase_advisor").includes("\n          ci/github/run-withheld.sh supabase_advisor - pnpm tsx scripts/check-supabase-advisors.ts\n"));
    assert.doesNotMatch(job("supabase_advisor"), /upload-artifact/);
    for (const [name, receipt] of [["prod_drift", "ci-receipts/prod-drift-status.tsv"], ["test_database_drift", "ci-receipts/test-drift.json"]]) assert.deepEqual([...job(name).matchAll(/^          path: (.+)$/gm)].map(match => match[1]), [receipt]);
    for (const name of names.filter(name => name !== "contract_canary" && name !== "release_token_expiry")) assert.equal(job(name).match(/\b(pnpm|ci\/gitlab\/(?!require-vars)[a-z-]+\.sh)\b/g).length, 1, `${name} runs its check only through run-withheld.sh`);
    {
      const withheld = (args, script) => {
        const temp = mkdtempSync(path.join(tmp, "withheld-"));
        writeFileSync(path.join(temp, "check.sh"), script);
        return { temp, ...spawnSync("bash", [path.join(root, "ci/github/run-withheld.sh"), ...args, "bash", path.join(temp, "check.sh")], { cwd: temp, encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: temp } }) };
      };
      const finding = 'echo "POLICY tenant_isolation differs"; echo "more detail" >&2; echo "rls 1" > receipt.tsv; exit 7\n';
      const failed = withheld(["prod_drift", "receipt.tsv"], finding);
      assert.equal(failed.status, 7, "the check's own exit code must survive");
      assert.doesNotMatch(failed.stdout + failed.stderr, /tenant_isolation|more detail/, "a finding must not reach the log");
      assert.match(failed.stdout, /^rls 1$/m);
      assert.match(failed.stderr, /^ERROR: prod_drift failed \(exit 7\)\. Its output is withheld/m);
      assert.match(readFileSync(path.join(failed.temp, "prod_drift.log"), "utf8"), /tenant_isolation[\s\S]*more detail/);
      const passed = withheld(["supabase_advisor", "-"], 'echo "nothing found"\n');
      assert.equal(passed.status, 0);
      assert.equal(passed.stdout, "OK: supabase_advisor passed.\n");
      assert.match(withheld(["prod_drift", "receipt.tsv"], "exit 3\n").stdout, /^No receipt was written/m);
      for (const args of [[], ["prod_drift"], ["Prod Drift", "-"]]) assert.equal(spawnSync("bash", [path.join(root, "ci/github/run-withheld.sh"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: tmp } }).status !== 0, true);
      assert.equal(spawnSync("bash", [path.join(root, "ci/github/run-withheld.sh"), "prod_drift", "-"], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: tmp } }).status, 2, "no command is not a pass");
    }
    // schedule_gate: no secret, the variable through env, and an answer only for an exact list.
    const gateJob = job("schedule_gate");
    assert.match(gateJob, /^    if: github\.ref_name == github\.event\.repository\.default_branch$/m);
    assert.doesNotMatch(gateJob, /secrets\.|environment:|permissions:|needs:/);
    assert.ok(gateJob.includes("      - id: gate\n        env:\n          ATC_SCHEDULED_JOBS: ${{ vars.ATC_SCHEDULED_JOBS }}\n        run: node ci/github/scheduled-jobs-gate.mjs"));
    assert.equal(workflow.match(/vars\.[A-Z]/g).length, 1);
    for (const name of names.slice(1)) assert.ok(gateJob.includes(`      ${name}: \${{ steps.gate.outputs.${name} }}\n`));
    const { listed, gated: gatedNames } = await import("./scheduled-jobs-gate.mjs");
    assert.deepEqual(gatedNames, names.slice(1));
    const off = { contract_canary: false, prod_drift: false, supabase_advisor: false, release_token_expiry: false };
    assert.deepEqual(listed(undefined), off);
    assert.deepEqual(listed(""), listed(undefined));
    assert.deepEqual(listed("prod_drift"), { ...off, prod_drift: true });
    assert.deepEqual(listed("release_token_expiry"), { ...off, release_token_expiry: true });
    assert.deepEqual(listed("supabase_advisor,contract_canary,prod_drift"), { ...off, contract_canary: true, prod_drift: true, supabase_advisor: true });
    for (const bad of ["prod_drift, supabase_advisor", " prod_drift", "prod_drift ", "prod-drift", "contracts", "PROD_DRIFT", "Prod_Drift", "prod_drift_x", "xprod_drift", "prod_drift,", ",prod_drift", "prod_drift,,supabase_advisor", "prod_drift;supabase_advisor", "prod_drift\n", "prod_drift,prod_drift", "test_database_drift", "nightly_full_test", "all", "true", ","]) assert.throws(() => listed(bad), /ATC_SCHEDULED_JOBS/, JSON.stringify(bad));
    {
      const gateRun = value => {
        const output = path.join(mkdtempSync(path.join(tmp, "gate-")), "output");
        writeFileSync(output, "");
        const result = spawnSync(process.execPath, [path.join(root, "ci/github/scheduled-jobs-gate.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...(value === undefined ? {} : { ATC_SCHEDULED_JOBS: value }) } });
        return { status: result.status, stderr: result.stderr, output: readFileSync(output, "utf8") };
      };
      assert.deepEqual(gateRun(undefined), { status: 0, stderr: "", output: "contract_canary=false\nprod_drift=false\nsupabase_advisor=false\nrelease_token_expiry=false\n" });
      assert.equal(gateRun("prod_drift").output, "contract_canary=false\nprod_drift=true\nsupabase_advisor=false\nrelease_token_expiry=false\n");
      const refusedGate = gateRun("prod-drift");
      assert.equal(refusedGate.status, 1);
      assert.equal(refusedGate.output, "", "a malformed list must switch nothing on");
      assert.match(refusedGate.stderr, /^ERROR: ATC_SCHEDULED_JOBS has 1 entry that is not one of: contract_canary, prod_drift, supabase_advisor, release_token_expiry\./);
    }
    assert.doesNotMatch(workflow, /prepare-test-db|db:reset|database-isolation\.sh|renovate/i, "nothing scheduled resets a database or runs Renovate");
    const reporter = job("report_failure");
    assert.ok(reporter.includes(`    needs: [schedule_gate, ${[...names.slice(0, -1), "release_token_guard", "release_token_expiry"].join(", ")}]\n    if: >-\n      always() && github.ref_name == github.event.repository.default_branch &&\n      (contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled'))\n`));
    assert.ok(reporter.includes("    permissions:\n      contents: read\n      issues: write\n"));
    // Two reporters that looked for a job's open issue at once would each open one.
    assert.ok(reporter.includes("    concurrency:\n      group: scheduled-failure-report\n      cancel-in-progress: false\n"));
    assert.equal(workflow.match(/cancel-in-progress: true/g), null);
    assert.doesNotMatch(reporter, /secrets\.|environment:/);
    assert.match(reporter, /\n        run: node ci\/github\/report-scheduled-failure\.mjs\n?$/);

    // The reporter, against a recorded `gh`: one issue per failed job, found again by its title,
    // and nothing in the text but the job's name and the run's address.
    const { failedJobs, report, title, label } = await import("./report-scheduled-failure.mjs");
    const needs = (results, gate = "success") => JSON.stringify(Object.fromEntries(["schedule_gate", ...names.slice(0, -1), "release_token_guard", "release_token_expiry"].map((name, index) => [name, { result: [gate, ...results][index] ?? "skipped", outputs: {} }])));
    assert.deepEqual(failedJobs(needs(["success", "skipped", "skipped", "skipped"], "failure")), ["schedule_gate"]);
    const runUrl = "https://github.com/example/repo/actions/runs/123";
    assert.deepEqual(failedJobs(needs(["success", "skipped", "skipped", "skipped"])), []);
    assert.deepEqual(failedJobs(needs(["failure", "skipped", "cancelled", "success"])), ["test_database_drift", "prod_drift"]);
    for (const bad of [undefined, "", "{}", needs(["failure", "skipped", "skipped", "unheard-of"]), JSON.stringify({ test_database_drift: { result: "failure" } }),
      JSON.stringify({ ...JSON.parse(needs(["failure", "skipped", "skipped", "skipped"])), "x; rm -rf /": { result: "failure" } })]) assert.throws(() => failedJobs(bad));
    const recorded = open => { const calls = []; return { calls, gh: args => { calls.push(args); return args[0] === "issue" && args[1] === "list" ? JSON.stringify(open) : ""; } }; };
    const quiet = recorded([]);
    assert.deepEqual(report({ needsJson: needs(["success", "skipped", "skipped", "skipped"]), runUrl, gh: quiet.gh }), []);
    assert.equal(quiet.calls.length, 0, "a run with no failure must not touch issues");
    // Another job's open issue, and a stranger's issue with a similar title, are not this job's.
    const mixed = recorded([{ number: 7, title: title("prod_drift") }, { number: 8, title: `${title("test_database_drift")} (copy)` }]);
    assert.deepEqual(report({ needsJson: needs(["failure", "skipped", "failure", "skipped"]), runUrl, gh: mixed.gh }), ["test_database_drift: opened an issue", "prod_drift: commented on #7"]);
    assert.deepEqual(mixed.calls.map(args => args.slice(0, 2).join(" ")), ["label create", "issue list", "issue create", "issue comment"]);
    assert.deepEqual(mixed.calls[1], ["issue", "list", "--state", "open", "--label", label, "--limit", "100", "--json", "number,title"]);
    const created = mixed.calls[2], commented = mixed.calls[3];
    assert.deepEqual(created.slice(0, 6), ["issue", "create", "--title", "Scheduled job failing: test_database_drift", "--label", label]);
    assert.deepEqual(commented.slice(0, 4), ["issue", "comment", "7", "--body"]);
    for (const text of [created.at(-1), commented.at(-1)]) {
      assert.ok(text.includes(runUrl));
      assert.doesNotMatch(text.replace(runUrl, "").replace(/`(test_database|prod)_drift`/g, ""), /https?:|postgres|drift|policy|grant|finding/i, "an issue must not carry what a job found");
    }
    for (const badUrl of [undefined, "", "http://github.com/a/b/actions/runs/1", `${runUrl}\nextra`, `${runUrl}?x=1`, "https://github.com/a/b/actions/runs/0"]) {
      const none = recorded([]);
      assert.throws(() => report({ needsJson: needs(["failure", "skipped", "skipped", "skipped"]), runUrl: badUrl, gh: none.gh }));
      assert.equal(none.calls.length, 0);
    }
  }
  // dev-head-watch.yaml (#769): the hourly reader of the default branch's head. Its token can start
  // a workflow and write issues, so it runs no code but its own inline script: no checkout, no
  // secret, no trigger a pull request can reach.
  {
    const file = readFileSync(path.join(root, ".github/workflows/dev-head-watch.yaml"), "utf8");
    const workflow = file.split("\n").filter(line => !/^\s*#/.test(line)).join("\n");
    assert.equal(workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:")), `\non:\n  schedule:\n    - cron: "23 * * * *"\n  workflow_dispatch:\n`);
    assert.match(workflow, /\npermissions: \{\}\n/, "the workflow's own token has no permission");
    assert.deepEqual(workflow.match(/^ +permissions:\n(?: {6}.+\n)+/gm), ["    permissions:\n      actions: write\n      contents: read\n      issues: write\n"], "the one job reads commits, starts Verify and writes the issue, nothing more");
    assert.doesNotMatch(workflow.slice(0, workflow.indexOf("node <<'WATCH'")), /pull_request|workflow_run|issue_comment|\bpush:/, "no trigger a pull request can reach");
    assert.doesNotMatch(workflow, /uses:|secrets\.|environment:/, "no checkout, no action, no secret");
    assert.ok(workflow.includes("\n    if: github.ref_name == github.event.repository.default_branch\n"), "a manual run from another branch does nothing");
    assert.ok(workflow.includes("concurrency:\n  group: dev-head-watch\n  cancel-in-progress: false\n"), "two watches at once would each open the issue");
    assert.equal(workflow.match(/\$\{\{[^}]*\}\}/g).join(" "), "${{ github.token }} ${{ github.repository }} ${{ github.event.repository.default_branch }}", "nothing is interpolated into the script itself");
    // What the watch starts must exist: verify.yaml takes a manual run, integration.yaml (secrets) does not.
    assert.match(readFileSync(path.join(root, ".github/workflows/verify.yaml"), "utf8"), /\n  workflow_dispatch:\n\npermissions:/);
    assert.doesNotMatch(readFileSync(path.join(root, ".github/workflows/integration.yaml"), "utf8"), /workflow_dispatch/);
    // A manual run skips the pull-request jobs, so off the default branch `verify` must fail (#786):
    // its result lands on a pull request's head commit under the required check's name.
    {
      const verify = readFileSync(path.join(root, ".github/workflows/verify.yaml"), "utf8");
      const gate = verify.slice(verify.indexOf("\n  verify:\n"));
      const steps = gate.split("\n").filter(line => !/^\s*#/.test(line)).join("\n");
      const head = "    steps:\n      - name: Refuse a hand-started run off the default branch\n        env:\n          DEFAULT_REF: refs/heads/${{ github.event.repository.default_branch }}\n        run: |\n";
      const from = steps.indexOf(head), to = steps.indexOf("      - name: Require every needed job\n");
      assert.ok(from !== -1 && to > from, "the refusal is the first step of `verify`, unconditional, and the tally follows it");
      assert.doesNotMatch(gate, /continue-on-error/, "nothing lets a failed step pass");
      assert.match(steps.slice(from + head.length, to), /^(?:(?: {10}.*)?\n)+$/, "nothing but the script follows `run:`: an `if:` or `continue-on-error:` after it would switch the step off (#791)");
      const refusal = steps.slice(from + head.length, to).replace(/^ {10}/gm, "");
      const status = env => spawnSync("bash", ["-euo", "pipefail", "-c", refusal], { env: { PATH: process.env.PATH, DEFAULT_REF: "refs/heads/dev", ...env }, encoding: "utf8" });
      for (const [event, ref] of [["pull_request", "refs/pull/7/merge"], ["push", "refs/heads/dev"], ["push", "refs/heads/release/1.2.3"], ["workflow_dispatch", "refs/heads/dev"]]) {
        assert.equal(status({ GITHUB_EVENT_NAME: event, GITHUB_REF: ref }).status, 0, `${event} on ${ref} passes`);
      }
      for (const [event, ref] of [["workflow_dispatch", "refs/heads/feature/x"], ["workflow_dispatch", "refs/heads/DEV"], ["workflow_dispatch", "refs/tags/dev"], ["workflow_dispatch", "refs/heads/dev/x"], ["schedule", "refs/heads/dev"], ["workflow_run", "refs/heads/dev"], ["", "refs/heads/dev"]]) {
        const run = status({ GITHUB_EVENT_NAME: event, GITHUB_REF: ref });
        assert.equal(run.status, 1, `${event || "no event"} on ${ref} is refused`);
        assert.match(run.stdout, /^::error::Verify started by /, "and says why");
      }
      for (const name of ["audit_marker_gate", "acceptance_gate", "classification_guard"]) assert.ok(verify.includes(`\n  ${name}:\n    if: github.event_name == 'pull_request'\n`), `${name} runs on pull requests only, which is why the refusal exists`);
    }

    // The script itself, against a recorded `gh`.
    const script = file.slice(file.indexOf("          node <<'WATCH'\n") + "          node <<'WATCH'\n".length, file.indexOf("\n          WATCH\n")).replace(/^ {10}/gm, "");
    assert.ok(script.startsWith("const { execFileSync }") && script.length > 1000, "expected the inline script");
    const bin = path.join(tmp, "watch-bin"), state = path.join(tmp, "watch-state.json"), calls = path.join(tmp, "watch-calls.ndjson");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2), state = JSON.parse(readFileSync(process.env.WATCH_STATE, "utf8"));
appendFileSync(process.env.WATCH_CALLS, JSON.stringify(args) + "\\n");
const out = args[0] === "api" ? (args[1].includes("/branches/") ? { commit: state.commit } : args[1].includes("/commits/") ? "x".repeat(2 ** 21) : { workflow_runs: state[args[1].includes("/verify.yaml/") ? "verify" : args[1].includes("/integration.yaml/") ? "integration" : "unknown"] })
  : args[0] === "issue" && args[1] === "list" ? state.issues : "";
process.stdout.write(typeof out === "string" ? out : JSON.stringify(out));
`, { mode: 0o755 });
    const sha = "d".repeat(40), url = id => `https://github.com/o/r/actions/runs/${id}`;
    const runOf = (id, conclusion, event = "push") => ({ event, status: conclusion ? "completed" : "in_progress", conclusion, html_url: url(id) });
    const watch = ({ verify = [], integration = [], issues = [], age = 3600, env = {} }) => {
      writeFileSync(state, JSON.stringify({ commit: { sha, commit: { committer: { date: new Date(Date.now() - age * 1000).toISOString() } } }, verify, integration, issues }));
      writeFileSync(calls, "");
      const result = spawnSync(process.execPath, ["-"], { input: script, encoding: "utf8", env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_REPO: "o/r", ATC_DEFAULT_BRANCH: "dev", WATCH_STATE: state, WATCH_CALLS: calls, ...env } });
      const made = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      return { status: result.status, out: result.stdout, err: result.stderr, calls: made, writes: made.filter(args => !(args[0] === "api" || (args[0] === "issue" && args[1] === "list"))) };
    };
    const mine = { number: 9, title: "The default branch is red" };

    // Green: passes, and writes nothing.
    const green = watch({ verify: [runOf(1, "success")], integration: [runOf(2, "success")] });
    assert.equal(green.status, 0, green.err);
    assert.deepEqual(green.writes, []);
    assert.deepEqual(green.calls.slice(0, 3).map(args => args[1]), ["repos/o/r/branches/dev", `repos/o/r/actions/workflows/verify.yaml/runs?branch=dev&head_sha=${sha}&per_page=20`, `repos/o/r/actions/workflows/integration.yaml/runs?branch=dev&head_sha=${sha}&per_page=20`]);
    assert.deepEqual(green.calls[3], ["issue", "list", "--state", "open", "--label", "default-branch-red", "--limit", "100", "--json", "number,title"]);
    assert.equal(watch({ verify: [runOf(1, null)], integration: [] }).status, 0, "a run still going is not red");

    // Red: fails, names the run, and opens the one issue; an open one is commented on instead.
    for (const conclusion of ["failure", "timed_out", "startup_failure", "cancelled"]) {
      const redRun = watch({ verify: [runOf(3, conclusion)], integration: [runOf(4, "success")] });
      assert.equal(redRun.status, 1, `a Verify run that ended ${conclusion} must fail the watch`);
      assert.ok(redRun.out.includes("dev is red: Verify. Opened an issue."));
      assert.deepEqual(redRun.writes.map(args => args.slice(0, 2).join(" ")), ["label create", "issue create"]);
      const created = redRun.writes[1];
      assert.deepEqual(created.slice(0, 6), ["issue", "create", "--title", mine.title, "--label", "default-branch-red"]);
      assert.ok(created.at(-1).startsWith(`\`dev\` is red at ${sha}:\n\n- Verify ended ${conclusion}: ${url(3)}\n\n`));
      assert.ok(!created.at(-1).includes(url(4)), "a green run is not listed as red");
    }
    // Integration alone red counts, and so does a red rerun started by hand; a stranger's look-alike issue is not ours.
    const both = watch({ verify: [runOf(5, "failure", "workflow_dispatch"), runOf(1, "success")], integration: [runOf(6, "failure")], issues: [{ number: 8, title: `${mine.title} (copy)` }, mine] });
    assert.equal(both.status, 1);
    assert.deepEqual(both.writes, [["issue", "comment", "9", "--body", `\`dev\` is red at ${sha}:\n\n- Verify ended failure: ${url(5)}\n- Integration ended failure: ${url(6)}`]]);
    const integrationOnly = watch({ verify: [runOf(1, "success")], integration: [runOf(6, "failure")], issues: [mine] });
    assert.equal(integrationOnly.status, 1, "a red Integration run must fail the watch");
    assert.ok(integrationOnly.out.includes("dev is red: Integration. Commented on #9."));
    // The newest run decides: an older red one, and a pull request's run of the same commit, do not.
    const rerun = watch({ verify: [runOf(7, "failure", "pull_request"), runOf(8, "success"), runOf(3, "failure")], integration: [runOf(2, "success")] });
    assert.equal(rerun.status, 0, rerun.err);
    assert.deepEqual(rerun.writes, []);

    // No run: started once the commit is past the grace period, and only Verify.
    const none = watch({ age: 901 });
    assert.equal(none.status, 0, none.err);
    assert.deepEqual(none.writes, [["workflow", "run", "verify.yaml", "--ref", "dev"]]);
    assert.ok(none.out.includes("Integration: no run for"));
    assert.deepEqual(watch({ age: 899 }).writes, [], "a commit inside the grace period may still be getting its push run");
    assert.deepEqual(watch({ verify: [runOf(7, "success", "pull_request")], age: 901 }).writes, [["workflow", "run", "verify.yaml", "--ref", "dev"]], "a pull request's run is not the branch's");
    assert.deepEqual(watch({ verify: [runOf(1, "success")], age: 901 }).writes, [], "Verify's grace period is not Integration's");

    // No Integration run (#775): only printed inside its own, longer grace period; after it, a person
    // is asked for one on the same issue, which must not claim that a run was red.
    const early = watch({ verify: [runOf(1, "success")], age: 7100 });
    assert.equal(early.status, 0, early.err);
    assert.deepEqual(early.writes, [], "Integration may still be getting its push run");
    assert.ok(early.out.includes(`Integration: no run for ${sha}.`));
    const asked = `\`dev\`'s head ${sha} has no Integration run, 2 hours or more after its commit. A person should start one by merging or pushing to \`dev\`: Integration runs only on a push, so the watch cannot start it. `;
    const missing = watch({ verify: [runOf(1, "success")], age: 7201 });
    assert.equal(missing.status, 1, "a head that never got an Integration run must fail the watch");
    assert.deepEqual(missing.writes.map(args => args.slice(0, 2).join(" ")), ["label create", "issue create"], "and Integration is never started");
    assert.deepEqual(missing.writes[1].slice(0, 6), ["issue", "create", "--title", mine.title, "--label", "default-branch-red"]);
    assert.ok(missing.writes[1].at(-1).startsWith(`${asked}This head's Verify run: ${url(1)}\n\n`));
    assert.doesNotMatch(missing.writes[1].at(-1) + missing.out, /\bred\b|Stop merging/, "no run was red, and a merge is what starts one");
    const missingAgain = watch({ verify: [runOf(1, "success")], issues: [mine], age: 7201 });
    assert.equal(missingAgain.status, 1);
    assert.deepEqual(missingAgain.writes, [["issue", "comment", "9", "--body", `${asked}This head's Verify run: ${url(1)}`]]);
    assert.equal(watch({ verify: [runOf(1, "success")], integration: [runOf(2, null)], age: 7201 }).status, 0, "a run still going is not missing");
    // Neither run: the issue is written before the Verify start is tried.
    const neither = watch({ age: 7201 });
    assert.equal(neither.status, 1);
    assert.deepEqual(neither.writes.map(args => args.slice(0, 2).join(" ")), ["label create", "issue create", "workflow run"]);
    assert.ok(neither.writes[1].at(-1).startsWith(`${asked}This head has no Verify run either.\n\n`));
    // A red Verify run and no Integration run are both named.
    assert.deepEqual(watch({ verify: [runOf(3, "failure")], issues: [mine], age: 7201 }).writes, [["issue", "comment", "9", "--body", `\`dev\` is red at ${sha}:\n\n- Verify ended failure: ${url(3)}\n\n${asked}This head's Verify run: ${url(3)}`]]);

    // Green again: the open issue is closed, but not while a run is unfinished or Verify has not passed.
    assert.deepEqual(watch({ verify: [runOf(1, "success")], integration: [runOf(2, "success")], issues: [mine] }).writes, [["issue", "close", "9", "--comment", `\`dev\` is green again at ${sha}: ${url(1)} and ${url(2)}`]]);
    // A head with no Integration run (#775) has not shown the red Integration run fixed.
    for (const pending of [{ verify: [runOf(1, null)], integration: [runOf(2, "success")] }, { verify: [runOf(1, "success")], integration: [runOf(2, null)] }, { verify: [runOf(1, "success")] }, { age: 100 },
      { verify: [runOf(1, "skipped")], integration: [runOf(2, "success")] }, { verify: [runOf(1, "success")], integration: [runOf(2, "skipped")] }]) {
      const kept = watch({ ...pending, issues: [mine] });
      assert.equal(kept.status, 0, kept.err);
      assert.deepEqual(kept.writes.filter(args => args[0] === "issue"), [], "the issue stays open until both runs passed on the head");
    }
    // Red and no Verify run at once: the issue is written before the start is tried, and the watch still fails.
    const redFirst = watch({ integration: [runOf(6, "failure")], age: 901 });
    assert.equal(redFirst.status, 1);
    assert.deepEqual(redFirst.writes.map(args => args.slice(0, 2).join(" ")), ["label create", "issue create", "workflow run"]);

    // Anything unreadable stops the watch before it writes.
    for (const bad of [{ env: { GH_REPO: "" } }, { env: { ATC_DEFAULT_BRANCH: "dev --repo x" } }, { verify: [{ ...runOf(3, "failure"), html_url: "https://evil.example/x" }] }]) {
      const stopped = watch(bad);
      assert.ok(stopped.status !== 0 && stopped.writes.length === 0, `must stop: ${JSON.stringify(bad)}`);
    }
  }
  // A plain YAML value cannot hold ": ". GitHub rejects the whole file, and on push it records a
  // failed run with no jobs, so the mistake shows only when the workflow is next needed.
  for (const file of readdirSync(path.join(root, ".github/workflows")).filter(name => name.endsWith(".yaml"))) {
    for (const line of readFileSync(path.join(root, ".github/workflows", file), "utf8").split("\n")) {
      const value = line.match(/^\s*(?:- )?[A-Za-z0-9_-]+: (.*)$/)?.[1];
      if (value && !/^['"|>&*!\[{#]/.test(value)) assert.doesNotMatch(value.replace(/ #.*$/, ""), /: /, `${file}: quote this value: ${line.trim()}`);
    }
  }
  await import("./test-release.mjs");
  await import("./test-risk-triggers.mjs");
  await import("./test-acceptance-gate.mjs");
  console.log("OK: GitHub port — classifier, required-check wiring, comment author filter, context mapping, the integration and scheduled workflows, the scheduled-failure reporter, and the dev head watch.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
