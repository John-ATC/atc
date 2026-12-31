// Tests for the acceptance gate (#770). Each case names the failure it exists to prevent. Loaded
// by test-github-port.mjs; also runs alone: node ci/github/test-acceptance-gate.mjs
//
// acceptance-gate-fixtures.json holds Markdown and the HTML GitHub returned for it, recorded with
// `gh api -X POST markdown -f mode=gfm -f context=John-ATC/atc -f text=<markdown>`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { countCriteria } from "./acceptance-gate.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const fixtures = JSON.parse(readFileSync(path.join(import.meta.dirname, "acceptance-gate-fixtures.json"), "utf8"));

// --- what counts as a criterion: one missed here is a criterion nobody is asked about -----------
const counted = Object.fromEntries(Object.entries(fixtures).map(([name, { html }]) => [name, countCriteria(html)]));
assert.deepEqual(counted, {
  list: 3, // not the bullets of other sections, nor one in an HTML comment
  nested: 3, // task-list items, CRLF: a nested bullet belongs to its parent, a sub-heading does not end the section
  label: 2, // a bold label starts a section and the next one ends it
  prose: 1, // a section with no bullets is one criterion, not none
  inline: 1,
  imported: 3, // an issue imported from the old account keeps its original text in a code block
  none: 0,
  pull: 0,
});
assert.equal(countCriteria(null), 0, "an issue with no body");
assert.equal(countCriteria(fixtures.list.html + fixtures.label.html), 5, "a second section is counted on from the first");

// --- the gate, as the job runs it, against a recorded API ----------------------------------------
let items = {}, commits = [];
const seen = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  seen.push({ method: req.method, path: url.pathname, auth: req.headers.authorization });
  const number = url.pathname.match(/^\/repos\/o\/r\/issues\/(\d+)$/)?.[1];
  const page = Number(url.searchParams.get("page"));
  const body = number ? items[number] : url.pathname === "/repos/o/r/pulls/7/commits" ? commits.slice((page - 1) * 100, page * 100) : undefined;
  res.statusCode = typeof body === "number" ? body : body ? 200 : 404;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body ?? { message: "Not Found" }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const api = `http://127.0.0.1:${server.address().port}`;

const issue = (html, state = "open") => ({ state, title: "t", body: "", body_html: html });
const pull = (html, body = "", title = "Add the gate") => ({ ...issue(html), title, body, pull_request: {} });
const commit = (message) => ({ sha: "c".repeat(40), commit: { message } });
// The shape GitHub returns for a heading and for lines written one under the other.
const body = (lines, followUps = []) => `<h2 dir="auto">Issues</h2>\n<p dir="auto">${lines.join("<br>\n")}</p>\n<h2 dir="auto">Follow-ups / not in scope</h2>\n<ul dir="auto">\n${followUps.map((text) => `<li>${text}</li>\n`).join("")}</ul>`;
const gate = async (description, { more = {}, messages = ["Add the gate"], title, raw, env = {} } = {}) => {
  items = {
    7: pull(description, raw, title),
    10: issue(fixtures.list.html), // three criteria
    20: issue(fixtures.none.html),
    30: issue(fixtures.list.html), // the open issue work is moved to
    40: issue(fixtures.list.html, "closed"),
    50: pull(fixtures.list.html),
    ...more,
  };
  commits = messages.map(commit);
  return run(process.execPath, ["ci/github/acceptance-gate.mjs"], { cwd: root, env: { PATH: process.env.PATH, GITHUB_API_URL: api, GITHUB_REPOSITORY: "o/r", ATC_PR_NUMBER: "7", GH_TOKEN: "test-token", ...env } })
    .then(({ stdout }) => ({ status: 0, errors: [], out: stdout }), (error) => ({ status: error.code, errors: error.stderr.split("\n").filter((line) => line.startsWith("ERROR: ")).map((line) => line.slice(7)), out: error.stdout, err: error.stderr }));
};
const passes = async (name, ...args) => {
  const result = await gate(...args);
  assert.deepEqual([result.status, result.errors], [0, []], `${name}: ${result.err}`);
  return result;
};
/** The refusal must be the only one, so no case passes on another rule's error. */
const refuses = async (name, expected, ...args) => {
  const result = await gate(...args);
  assert.equal(result.status, 1, `${name} must fail the gate: ${result.out}`);
  assert.equal(result.errors.length, 1, `${name}: ${result.err}`);
  assert.match(result.errors[0], expected, name);
};
const met = (n, ...ks) => ks.map((k) => `#${n}.${k}: met — ci/github/x.mjs:12 and its test`);

try {
  // Passing.
  await passes("every criterion met", body(["refs #10", ...met(10, 1, 2, 3)]));
  assert.deepEqual(new Set(seen.map(({ method, auth }) => `${method} ${auth}`)), new Set(["GET Bearer test-token"]), "the gate only reads");
  await passes("met, split and question", body(["refs #10", ...met(10, 1), "#10.2: split → #30", "#10.3: question — should a fork run it?"]));
  await passes("part of", body(["part of #10", ...met(10, 1), "#10.2: not in this PR → #10", "#10.3: not in this PR -&gt; #30"], ["#30: the rest"]));
  await passes("nested and task-list bullets", body(["refs #60", ...met(60, 1, 2, 3)]), { more: { 60: issue(fixtures.nested.html) } });
  await passes("a CRLF description", fixtures.pull.html.replace("</pre>", "</pre><p>#769.2: met — ci/github/x.mjs:12</p>"), {
    raw: fixtures.pull.markdown, more: { 770: issue(fixtures.list.html), 769: issue(fixtures.label.html), 751: issue(""), 752: issue("") } });
  await passes("no acceptance section, said so", body(["refs #20", "#20: no acceptance section — the symptom no longer reproduces"]));
  const pr = await passes("a reference to a pull request", body(["refs #50"]));
  assert.match(pr.out, /#50 is a pull request: it has no criteria/);
  await passes("the sweep executor's form", body(["Completed: #10 — remainder: #30", ...met(10, 1, 2), "#10.3: split → #30"]));
  await passes("no issue", body(["None. Wording only."]));

  // What no line accounts for, and lines that account for nothing.
  await refuses("a skipped criterion", /^#10\.2 has no line/, body(["refs #10", ...met(10, 1, 3)]));
  await refuses("a line inside a comment or a code block", /^#769\.2 has no line/, fixtures.pull.html, { more: { 770: issue(fixtures.list.html), 769: issue(fixtures.label.html), 751: issue(""), 752: issue("") } });
  await refuses("an invented criterion", /^#10\.4 is not a criterion of #10, which states 3/, body(["refs #10", ...met(10, 1, 2, 3, 4)]));
  await refuses("criterion zero", /^#10\.0 is not a criterion/, body(["refs #10", ...met(10, 0, 1, 2, 3)]));
  await refuses("a criterion answered twice", /^#10\.1 has more than one line/, body(["refs #10", ...met(10, 1, 1, 2, 3)]));
  await refuses("lines for an issue not referenced", /^#30 has disposition lines but no `refs #30`/, body(["refs #10", ...met(10, 1, 2, 3), ...met(30, 1)]));
  await refuses("a bare met", /^#10\.1: "met" needs its evidence/, body(["refs #10", "#10.1: met — done", ...met(10, 2, 3)]));
  await refuses("a malformed line", /^The line for #10\.4 is not one of the forms/, body(["refs #10", ...met(10, 1, 2, 3), "#10.4 mostly met"]));
  await refuses("no acceptance section and no line saying so", /^#20 has no acceptance section: say so/, body(["refs #20"]));
  await refuses("a false claim of no acceptance section", /^#10 is said to have no acceptance section, but it states 3/, body(["refs #10", ...met(10, 1, 2, 3), "#10: no acceptance section — nothing to check"]));

  // Work moved to a place where nobody will find it.
  await refuses("a split to a closed issue", /^#10\.3 cites #40, which is closed/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #40"]));
  await refuses("a split to an issue that does not exist", /^#10\.3 cites #99, which does not exist/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #99"]));
  await refuses("a split to a deleted issue", /^#10\.3 cites #98, which does not exist/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #98"]), { more: { 98: 410 } });
  await refuses("a split to a pull request", /^#10\.3 cites #50, which is a pull request/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #50"]));
  await refuses("a split to a second, closed issue", /^#10\.3 cites #40, which is closed/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #30, #40"]));
  await refuses("a split to itself", /^#10\.3 is split to its own issue/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #10"]));
  await refuses("unfinished work on an issue called finished", /^#10\.3 is "not in this PR", but #10 is referenced as finished/, body(["refs #10", ...met(10, 1, 2), "#10.3: not in this PR → #30"]));
  await refuses("a remainder on a closed issue", /^A remainder cites #40, which is closed/, body(["Completed: #10 — remainder: #40", ...met(10, 1, 2, 3)]));
  await refuses("a follow-up on a closed issue", /^The follow-ups section cites #40, which is closed/, body(["None"], ["#30: open", "#40: closed"]));
  await refuses("a follow-up on an issue that does not exist", /^The follow-ups section cites #99, which does not exist/, body(["None"], ["later: #99"]));

  // References the gate would otherwise not see.
  await refuses("a second issue after a comma", /^The Issues section names #30 without/, body(["refs #10, #30", ...met(10, 1, 2, 3)]));
  await refuses("a reference outside the section", /^#10 is referenced outside the Issues section only/, `<p>This is part of #10.</p>${body(["None"])}`);
  await refuses("an issue that does not exist", /^The Issues section references #99, which does not exist/, body(["refs #99"]));
  await refuses("an issue both finished and unfinished", /^#10 is referenced both/, body(["refs #10, part of #10", ...met(10, 1, 2, 3)]));
  await refuses("an empty Issues section", /^The "## Issues" section must reference an issue/, body([]));
  await refuses("no Issues section", /^The "## Issues" section must reference an issue/, "<p>Hello.</p>");

  // Closing keywords: GitHub reads them in the description and in the squash commit's message.
  for (const text of ["Closes #10", "this does not close #10", "Fixed: #10", "resolves o/r#10", "fix https://github.com/o/r/issues/10", "closes GH-10"]) {
    await refuses(`"${text}" in the description`, /^The description has a closing keyword/, body(["None"]), { raw: text });
    await refuses(`"${text}" in a commit`, /^Commit cccccccc has a closing keyword/, body(["None"]), { messages: [...Array(100).fill("Quiet"), `Subject\n\n${text}`] });
  }
  await refuses("a closing keyword in the title", /^The title has a closing keyword/, body(["None"]), { title: "Fix #10" });
  await passes("a scope in parentheses, which GitHub ignores", body(["None"]), { title: "fix(#10): the label", raw: "The prefix #10 closes nothing." });

  // Dependabot's own pull requests are exempt, changelog quotes included; nobody else can claim to be it.
  const bump = `<p>Bumps x from 1 to 2.</p>\n<ul>\n<li>fixes <a href="https://redirect.github.com/x/x/issues/123">#123</a></li>\n</ul>`;
  const by = (login, type, extra = {}) => ({ more: { 7: { ...pull(bump, "Bumps x from 1 to 2.", "Bump x from 1 to 2"), user: { login, type }, ...extra } } });
  const exempt = await passes("Dependabot itself", "", by("dependabot[bot]", "Bot"));
  assert.match(exempt.out, /^Exempt: GitHub reports this pull request's author as the bot dependabot\[bot\]/);
  const claims = { head: { ref: "dependabot/npm_and_yarn/x-2" }, title: "Bump x from 1 to 2 by dependabot[bot]", body: "Opened by dependabot[bot] (Bot)." };
  for (const [name, options] of [
    ["a user named dependabot", by("dependabot", "User")],
    ["a bot named dependabot", by("dependabot", "Bot")],
    ["the bot's login on a user account", by("dependabot[bot]", "User")],
    ["another bot", by("renovate[bot]", "Bot")],
    ["a person's branch, title and description that claim Dependabot", by("someone", "User", claims)],
  ]) {
    const result = await gate("", options);
    assert.equal(result.status, 1, `${name} must not be exempt: ${result.out}`);
    assert.ok(result.errors.some((error) => error.startsWith('The "## Issues" section must reference an issue')), result.err);
    assert.ok(result.errors.some((error) => error.startsWith("The description has a closing keyword")), "the quoted changelog is what the exemption has to cover");
  }

  // An answer the gate could not get is not a pass, and nothing the author wrote reaches the log.
  const down = await gate(body(["refs #10", ...met(10, 1, 2, 3)]), { more: { 10: 500 } });
  assert.ok(down.status !== 0 && /GitHub answered 500/.test(down.err), "an API error must fail the gate");
  assert.ok((await gate(body(["None"]), { env: { ATC_PR_NUMBER: "" } })).status !== 0, "no pull request number is not a pass");
  assert.ok((await gate("", { more: { 7: issue("") } })).status !== 0, "an issue is not a pull request");
  const hostile = await gate(body(["refs #10", "#10.1: ::add-mask::x ##[group]x", "::error::x"]));
  assert.doesNotMatch(hostile.out + hostile.err, /::|##\[/, "the runner acts on such text in a log");

  // --- the job: read-only token, no secret, and no file of the pull request run -----------------
  const workflow = readFileSync(path.join(root, ".github/workflows/verify.yaml"), "utf8");
  const job = workflow.slice(workflow.indexOf("\n  acceptance_gate:\n") + 1).split(/\n(?:\n| {2}#)/)[0];
  assert.match(job, /\n {4}if: github\.event_name == 'pull_request'\n/);
  assert.match(job, /\n {4}permissions:\n {6}contents: read\n {6}pull-requests: read\n {6}issues: read\n {4}steps:\n/, "the token can read and nothing else");
  assert.doesNotMatch(job, /secrets\.|environment:|setup-job|continue-on-error/);
  assert.deepEqual([...job.matchAll(/\$\{\{ (.+?) \}\}/g)].map((m) => m[1]), ["github.event.repository.default_branch", "github.event.pull_request.head.sha", "github.token"], "nothing the author wrote is put into the workflow");
  assert.ok(job.includes("        if: hashFiles('ci/github/acceptance-gate.mjs') == ''\n        with:\n          persist-credentials: false\n          ref: ${{ github.event.pull_request.head.sha }}\n"), "the pull request's own copy judges it only when the default branch has none");
  assert.ok(job.endsWith("\n        run: node ci/github/acceptance-gate.mjs"));
  console.log("OK: acceptance gate — criteria, dispositions, follow-ups, closing keywords, and the job's token.");
} finally {
  server.close();
}
