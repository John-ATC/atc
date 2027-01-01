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
import { readCriteria } from "./acceptance-gate.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const fixtures = JSON.parse(readFileSync(path.join(import.meta.dirname, "acceptance-gate-fixtures.json"), "utf8"));

// --- what counts as a criterion: one missed here is a criterion nobody is asked about -----------
// Each refusal's whole text, because each ends with its own remedy.
const EDIT = 'Edit that issue so that each criterion is a top-level bullet under a "## Acceptance" heading';
const PARAGRAPH = `a paragraph numbers or letters them. ${EDIT}. A note goes after the list and starts with "Note:"; alternatives are written "either (a) … or (b) …", with "either" directly before the first mark`;
const BULLET = "one bullet numbers or letters several. Edit that issue to give each its own bullet, or reword that bullet";
const BOLD = `a bold paragraph follows them, which may be one more or the end of them. ${EDIT}`;
const SEVERAL = `the section has several paragraphs and no list. ${EDIT}`;
const LABEL = `another label follows them, and a list follows that. ${EDIT}, and the other list is under a heading of its own`;
const FENCE = "a code fence inside its code block is never closed. Edit that issue to close it";
const MENTION = 'its text mentions acceptance, but no Acceptance section states any. If it has none, take the word out of its text; otherwise edit it so that each criterion is a top-level bullet under a "## Acceptance" heading';
const read = (html) => { const { count, unclear } = readCriteria(html); return unclear || count; };
assert.deepEqual(Object.fromEntries(Object.entries(fixtures).map(([name, { html }]) => [name, read(html)])), {
  list: 3, // not the bullets of other sections, nor one in an HTML comment
  nested: 3, // task-list items, CRLF: a nested bullet belongs to its parent, a sub-heading does not end the section
  prose: 1, // a section of one paragraph is one criterion, not none
  inline: 1,
  labelled: 1, // "Why deferred: …" after a labelled criterion is not another one, nor is its numbering
  imported: 3, // an issue imported from the old account keeps its original text in a code block
  none: 0,
  pull: 0,
  detail: 2, // "(a) …; (b) …" inside one of several bullets is that bullet's detail, like a nested list
  either: 1, // "either (a) … or (b) …" is one criterion
  note: 2, // a numbered note after the list adds nothing and hides nothing
  evidence: 2, // an "Acceptance evidence: …" paragraph after a labelled list is not one more criterion
  evidenceHeading: 3, // but a heading of that name starts a section, whose bullets count
  evidenceList: 2, // and so does a list under that label
  // Shapes that could hold more criteria than would be counted: refused, never guessed.
  label: LABEL,
  otherList: LABEL,
  boldItem: BOLD,
  enumerated: PARAGRAPH,
  lettered: PARAGRAPH,
  unmarkedNote: PARAGRAPH,
  nearNote: PARAGRAPH, // a sentence that only starts with "Notes" is no note
  evidenceNumbered: PARAGRAPH,
  evidenceLines: PARAGRAPH, // nor when the second number is on the next line
  evidenceParagraphs: PARAGRAPH, // or in the next paragraph
  evidenceAfterLabel: PARAGRAPH, // or is followed by a colon, after another labelled paragraph
  numberedBullet: BULLET,
  leadingBullet: BULLET,
  looseBullet: BULLET, // blank lines between bullets make GitHub wrap each one's text in a paragraph
  looseLetters: BULLET,
  wrappedImport: BULLET,
  openFence: FENCE,
  paragraphs: SEVERAL,
  bullet: MENTION,
  mentions: MENTION,
  noCriteria: MENTION,
});
assert.equal(read(null), 0, "an issue with no body");
assert.equal(read(fixtures.list.html + fixtures.inline.html), 4, "a second section is counted on from the first");
assert.match(read("<pre>## Acceptance\n- a\n```\n- b</pre>"), /never closed/, "a fence left open must not hide a criterion");
assert.match(read("<pre>## Acceptance\n- a\n```\nopen\n```bash\n# b\n```\n- c\n```js\nopen</pre>"), /never closed/, "two open fences do not pair up");
assert.equal(read("<pre>## Acceptance\n- a\n```\n~~~\n# b\n```\n- c</pre>"), 2, "a fence closes only with its own marks");
assert.equal(read("<pre>```\nnever closed</pre>"), 0, "a code block that cannot hold an Acceptance section is not judged");
// In an imported issue, which lines after a bullet are still that bullet's text, as GitHub would render them.
const imported = (...lines) => read(`<pre>${lines.join("\n")}</pre>`);
for (const [name, between] of [["a blank line", [""]], ["a fenced block", ["```", "x", "```"]], ["a fenced block inside the bullet", ["  ```", "  x", "  ```"]], ["a rule", ["---"]], ["a rule of spaced dashes", ["- - -"]], ["a rule of spaced stars", ["* * *"]], ["a quote", ["> x"]]]) {
  assert.equal(imported("## Acceptance", "- a", "- b", ...between, "(1) c; (2) d"), PARAGRAPH, `a numbered paragraph after ${name} is not the last bullet's`);
  assert.equal(imported("**Acceptance:**", "- a", "- b", ...between, "**c must hold**"), BOLD, `a bold paragraph after ${name} is not the last bullet's`);
}
assert.equal(imported("## Acceptance", "1. a", "2. b", "", "  (1) c; (2) d"), PARAGRAPH, "a numbered item's text starts at the third column");
assert.equal(imported("## Acceptance", "- a", "- b", "```", "x", "```", "  (1) c; (2) d"), PARAGRAPH, "a fenced block left of the bullet's text ends it");
assert.equal(imported("## Acceptance", "- a", "- b", "", "  which covers (1) c; (2) d"), 2, "an indented paragraph after a blank line is still the bullet's detail");
assert.equal(imported("## Acceptance", "- a", "- b covers", "(1) c; (2) d"), 2, "so is a line the bullet wraps onto");
for (const start of ["[ ] ", "[x] **", "**Both:** "]) assert.equal(imported("## Acceptance", "- a", `- ${start}(1) c; (2) d`), BULLET, `"${start}" does not hide the numbering that starts a bullet`);
assert.equal(imported("**Acceptance:**", "- a", "- Acceptance evidence: the run is linked"), 2, "a bullet is a criterion whatever it starts with");
assert.equal(imported("## Acceptance", "", "- a", "- b covers", "(1) c; (2) d"), 2, "a blank line before the list does not end its last bullet");
assert.equal(imported("**Acceptance:**", "- a", "**Acceptance evidence:** the run"), 1, "evidence the bullet wraps onto is not one more criterion");
assert.equal(imported("**Acceptance:**", "- a", "**Acceptance evidence:** (1) c;", "(2) d"), BULLET, "nor does it hide its numbering");
assert.equal(imported("## Acceptance", "- a", "- b", "", "**Note**: (1) c; (2) d"), 2, "a note's colon may follow the bold marks");
// Only after a list are evidence and a note something other than criteria.
assert.equal(read("<p><strong>Acceptance:</strong> the export opens.</p><p><strong>Acceptance evidence:</strong> the run.</p>"), 2, "with no list, an evidence paragraph counts");
assert.equal(read("<h2>Acceptance</h2><ul><li>a</li></ul><h2>Other</h2><p><strong>Acceptance evidence:</strong> b</p>"), 2, "so does one after another heading has ended the list's section");
assert.equal(read("<h2>Acceptance</h2><p>The export opens.</p><p>Note: the import works too.</p>"), SEVERAL, "with no list, a note may be a criterion");
assert.equal(read("<h2>Acceptance</h2><p>i. the export opens; ii. the import works</p>"), PARAGRAPH, "Roman numerals count as well");
assert.equal(read("<h2>Acceptance</h2><ul><li>call f(a), then f(b)</li></ul>"), 1, "two calls are not two criteria");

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
  // GitHub names the new address of a moved issue; here it is an open one, so following it would pass.
  if (body === 301) res.setHeader("location", "/repos/o/r/issues/30");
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
const TWO = "<h2>Acceptance</h2><ul><li>a</li><li>b</li></ul>";
const met = (n, ...ks) => ks.map((k) => `#${n}.${k}: met — ci/github/x.mjs:12 and its test`);

try {
  // Passing.
  await passes("every criterion met", body(["refs #10", ...met(10, 1, 2, 3)]));
  assert.deepEqual(new Set(seen.map(({ method, auth }) => `${method} ${auth}`)), new Set(["GET Bearer test-token"]), "the gate only reads");
  await passes("met, split and question", body(["refs #10", ...met(10, 1), "#10.2: split → #30", "#10.3: question — should a fork run it?"]));
  await passes("part of", body(["part of #10", ...met(10, 1), "#10.2: not in this PR → #10", "#10.3: not in this PR -&gt; #30"], ["#30: the rest"]));
  await passes("nested and task-list bullets", body(["refs #60", ...met(60, 1, 2, 3)]), { more: { 60: issue(fixtures.nested.html) } });
  await passes("a CRLF description", fixtures.pull.html.replace("</pre>", "</pre><p>#769.2: met — ci/github/x.mjs:12</p>"), {
    raw: fixtures.pull.markdown, more: { 770: issue(fixtures.list.html), 769: issue(TWO), 751: issue(""), 752: issue("") } });
  await passes("no acceptance section, said so", body(["refs #20", "#20: no acceptance section — the symptom no longer reproduces"]));
  const pr = await passes("a reference to a pull request", body(["refs #50"]));
  assert.match(pr.out, /#50 is a pull request: it has no criteria/);
  await passes("the sweep executor's form", body(["Completed: #10 — remainder: #30", ...met(10, 1, 2), "#10.3: split → #30"]));
  await passes("no issue", body(["None. Wording only."]));
  for (const word of ["Refs", "refs:", "Refs:", "REFS", "Implements"]) await passes(`"${word}" is a reference`, body([`${word} #10`, ...met(10, 1, 2, 3)]));
  await passes("a sentence that starts with None beside a reference", body(["refs #10", ...met(10, 1, 2, 3), "None of these needs a migration."]));
  for (const none of ["None", "None.", "none — wording only"]) await passes(`"${none}" is None`, body([none]));
  await passes("a title and a commit that repeat the section's reference", body(["refs #10", ...met(10, 1, 2, 3)]), { title: "Add the gate (refs #10)", messages: ["Subject\n\npart of #10"] });
  // A pushed message cannot be edited, so nothing in the description could clear a refusal of it.
  const gone = await passes("None and a commit that references a number that is no issue", body(["None"]), { messages: ["Subject\n\npart of #99"] });
  assert.match(gone.out, /^Commit cccccccc references #99, which does not exist: nothing to account for\.$/m);
  await passes("ten visible characters", body(["refs #10", "#10.1: met — 1234567890", ...met(10, 2, 3)]));

  // What no line accounts for, and lines that account for nothing.
  await refuses("a skipped criterion", /^#10\.2 has no line/, body(["refs #10", ...met(10, 1, 3)]));
  await refuses("a line inside a comment or a code block", /^#769\.2 has no line/, fixtures.pull.html, { more: { 770: issue(fixtures.list.html), 769: issue(TWO), 751: issue(""), 752: issue("") } });
  await refuses("an invented criterion", /^#10\.4 is not a criterion of #10, which states 3/, body(["refs #10", ...met(10, 1, 2, 3, 4)]));
  await refuses("criterion zero", /^#10\.0 is not a criterion/, body(["refs #10", ...met(10, 0, 1, 2, 3)]));
  await refuses("a criterion answered twice", /^#10\.1 has more than one line/, body(["refs #10", ...met(10, 1, 1, 2, 3)]));
  await refuses("lines for an issue not referenced", /^#30 has disposition lines but no `refs #30`/, body(["refs #10", ...met(10, 1, 2, 3), ...met(30, 1)]));
  await refuses("a bare met", /^#10\.1: "met" needs its evidence/, body(["refs #10", "#10.1: met — done", ...met(10, 2, 3)]));
  await refuses("a malformed line", /^The line for #10\.4 is not one of the forms/, body(["refs #10", ...met(10, 1, 2, 3), "#10.4 mostly met"]));
  await refuses("no acceptance section and no line saying so", /^#20 has no acceptance section: say so/, body(["refs #20"]));
  await refuses("a claim of no acceptance section on a pull request", /^#50 is said to have no acceptance section, but it is a pull request/, body(["refs #50", "#50: no acceptance section — nothing to check"]));
  await refuses("a false claim of no acceptance section", /^#10 is said to have no acceptance section, but it states 3/, body(["refs #10", ...met(10, 1, 2, 3), "#10: no acceptance section — nothing to check"]));

  await refuses("nine visible characters and invisible ones", /^#10\.1: "met" needs its evidence/, body(["refs #10", "#10.1: met — 123456789\u200b\u2060\u00ad\ufe0f\u3164 \u2800", ...met(10, 2, 3)]));

  // An issue whose criteria cannot be counted: the author is told what to change in it, whatever
  // the lines say. The first is the shape of an issue stating three criteria that counted as one.
  await refuses("criteria numbered inside a paragraph", /^The acceptance criteria of #60 cannot be counted: a paragraph numbers or letters them\. Edit that issue so that each criterion is a top-level bullet under a "## Acceptance" heading\. .+ Then re-run this job\.$/, body(["refs #60", ...met(60, 1)]), { more: { 60: issue(fixtures.enumerated.html) } });
  await refuses("a bold paragraph between two criteria", /^The acceptance criteria of #60 cannot be counted: a bold paragraph/, body(["refs #60", ...met(60, 1)]), { more: { 60: issue(fixtures.boldItem.html) } });
  for (const name of ["bullet", "mentions", "noCriteria"]) await refuses(`"no acceptance section" on an issue that mentions one (${name})`, /^The acceptance criteria of #60 cannot be counted: its text mentions acceptance.+If it has none, take the word out of its text; .+ Then re-run this job\.$/, body(["refs #60", "#60: no acceptance section — the symptom is gone"]), { more: { 60: issue(fixtures[name].html) } });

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

  await refuses("a split to an issue moved to another repository", /^#10\.3 cites #97, which does not exist/, body(["refs #10", ...met(10, 1, 2), "#10.3: split → #97"]), { more: { 97: 301 } });

  // References the gate would otherwise not see.
  await refuses("a second issue after a comma", /^The Issues section names #30 without/, body(["refs #10, #30", ...met(10, 1, 2, 3)]));
  await refuses("a reference outside the section", /^#10 is referenced outside the Issues section only/, `<p>This is part of #10.</p>${body(["None"])}`);
  await refuses("an issue that does not exist", /^The Issues section references #99, which does not exist/, body(["refs #99"]));
  await refuses("an issue both finished and unfinished", /^#10 is referenced both/, body(["refs #10, part of #10", ...met(10, 1, 2, 3)]));
  await refuses("None beside a reference", /^The Issues section says `None` and references an issue/, body(["None", "refs #10", ...met(10, 1, 2, 3)]));
  await refuses("None beside a bare number", /^The Issues section names #10 without/, body(["None, see #10"]));
  await refuses("a sentence that starts with None and no reference", /^The "## Issues" section must reference an issue/, body(["None of these needs a migration."]));
  for (const lines of [["None"], ["refs #30", ...met(30, 1, 2, 3)]]) {
    await refuses(`"${lines[0]}" and another issue in the title`, /^The title references #10, but the Issues section does not\. Take it out of the title, or list it there: `refs #10` and a line for each of its criteria\./, body(lines), { title: "Add the gate (refs #10)" });
    await refuses(`"${lines[0]}" and another issue in a commit`, /^Commit cccccccc references #10, but the Issues section does not\. Changing a pushed message means rewriting history, so list the issue there instead: `refs #10` and a line for each of its criteria\. If work on it remains, write `part of #10`, and `#10\.k: not in this PR → #M`/, body(lines), { messages: ["Quiet", "Subject\n\nrefs #10"] });
    for (const list of ["#30, #10", "#30; #10", "#30 and #10", "#30,\n#10", "#30 #10"]) {
      if (lines.length > 1) await refuses(`a second issue in a commit's list (${JSON.stringify(list)})`, /^Commit cccccccc references #10/, body(lines), { messages: [`Subject\n\nrefs ${list}`] });
    }
  }
  await passes("the remedy that message names", body(["part of #10", ...[1, 2, 3].map((k) => `#10.${k}: not in this PR → #10`)]), { messages: ["Subject\n\nrefs #10"] });
  await refuses("None and a commit that references an issue moved to another repository", /^Commit cccccccc references #97, which was moved to another repository.+new branch/, body(["None"]), { more: { 97: 301 }, messages: ["Subject\n\nrefs #97"] });
  await refuses("a number that is no issue in the title", /^The title references #99/, body(["None"]), { title: "Add the gate (refs #99)" });
  await refuses("a second issue in a list outside the section", /^#10 is referenced outside the Issues section only/, `<p>This is part of #30, #10.</p>${body(["refs #30", ...met(30, 1, 2, 3)])}`);
  for (const text of ["refs #10", "Part of #10", "Completed: #10", "Refs: #10"]) {
    await refuses(`None and "${text}" in a commit`, /^Commit cccccccc references #10/, body(["None"]), { messages: ["Quiet", `Subject\n\n${text}`] });
  }
  await refuses("None and \"Implements\" in the description", /^#10 is referenced outside the Issues section only/, `<p>Implements #10.</p>${body(["None"])}`);
  await refuses("an empty Issues section", /^The "## Issues" section must reference an issue/, body([]));
  await refuses("no Issues section", /^The "## Issues" section must reference an issue/, "<p>Hello.</p>");

  // GitHub's list of commits stops at 250: a closing keyword in a later one would go unseen.
  await passes("249 commits", body(["None"]), { messages: Array(249).fill("Quiet") });
  await refuses("250 commits", /^GitHub lists at most 250 commits/, body(["None"]), { messages: Array(250).fill("Quiet") });

  // Closing keywords: GitHub reads them in the description and in the squash commit's message.
  for (const [keyword, text] of [["closes", "Closes #10"], ["close", "this does not close #10"], ["fixed", "Fixed: #10"], ["resolves", "resolves o/r#10"], ["fix", "fix https://github.com/o/r/issues/10"], ["closes", "closes GH-10"], ["closes", "`Closes #10` in backticks"]]) {
    const names = (where) => new RegExp(`^${where} has the closing keyword "${keyword}" before #10\\. GitHub may close`);
    await refuses(`"${text}" in the description`, names("The description"), body(["None"]), { raw: text });
    await refuses(`"${text}" in a commit`, names("Commit cccccccc"), body(["None"]), { messages: [...Array(100).fill("Quiet"), `Subject\n\n${text}`] });
  }
  await refuses("a closing keyword in the title", /^The title has the closing keyword "fix" before #10/, body(["None"]), { title: "Fix #10" });
  await refuses("evidence that ends in a keyword", /^The description has the closing keyword "fixed" before #10\. The text before a `#10\.k:` line ends in that word.+a full stop\.$/, body(["refs #10", "#10.1: met — the old symptom is fixed", ...met(10, 2, 3)]));
  await passes("the same evidence with a full stop", body(["refs #10", "#10.1: met — the old symptom is fixed.", ...met(10, 2, 3)]));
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
    assert.ok(result.errors.some((error) => error.startsWith('The description has the closing keyword "fixes" before #123')), "the quoted changelog is what the exemption has to cover");
  }

  // An answer the gate could not get is not a pass, and nothing the author wrote reaches the log.
  const down = await gate(body(["refs #10", ...met(10, 1, 2, 3)]), { more: { 10: 500 } });
  assert.ok(down.status !== 0 && /GitHub answered 500/.test(down.err), "an API error must fail the gate");
  assert.ok((await gate(body(["None"]), { env: { ATC_PR_NUMBER: "" } })).status !== 0, "no pull request number is not a pass");
  assert.match((await gate(body(["None"]), { more: { 7: issue(body(["None"])) } })).err ?? "", /#7 is not a pull request/, "an issue is not a pull request");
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
