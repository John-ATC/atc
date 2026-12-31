// The acceptance gate (#770): a pull request accounts, one line each, for every acceptance
// criterion of the issues it references, and every follow-up it cites is an open issue. The line
// forms are in .github/pull_request_template.md; the rules are in docs/cicd/github-actions-port.md.
// Run: GITHUB_API_URL=https://api.github.com GITHUB_REPOSITORY=<owner/repo> ATC_PR_NUMBER=<n>
//      GH_TOKEN=<token> node ci/github/acceptance-gate.mjs
//
// It reads the live pull request, never the event payload, so a re-run judges the edited body.
// It reads the HTML GitHub renders, not the Markdown: the criteria are the bullets a reader sees,
// and nothing inside an HTML comment or a code block counts. The bodies are untrusted, so no
// message quotes them: this log is public and the runner acts on some of what a log line says.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const INLINE = /^(?:a|b|code|del|em|g-emoji|i|img|input|ins|kbd|mark|s|samp|small|span|strong|sub|sup|tt|var)$/;
const ENTITIES = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };

/** One entry per rendered line: a paragraph, heading, list item or `<br>` piece. */
function visibleLines(html) {
  const lines = [];
  let line, depth = 0, heading = 0, code = false;
  const start = (item) => lines.push(line = { text: "", item, depth, heading, code, bold: false });
  start(false);
  for (const [token, close, tag] of (html ?? "").matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9-]*)(?:"[^"]*"|'[^']*'|[^"'>])*>|[^<]+|</gi)) {
    if (!tag) {
      if (!token.startsWith("<!--")) line.text += token;
      continue;
    }
    const name = tag.toLowerCase();
    if (INLINE.test(name)) {
      if (name === "strong" && !line.text.trim()) line.bold = true;
      continue;
    }
    if (/^h[1-6]$/.test(name)) heading = close ? 0 : Number(name[1]);
    if (name === "ul" || name === "ol") depth += close ? -1 : 1;
    if (name === "pre") code = !close;
    start(name === "li" && !close);
  }
  for (const entry of lines) {
    entry.text = entry.text.replace(/&(?:lt|gt|quot|#39|amp);/g, (e) => ENTITIES[e]);
    if (!entry.code) entry.text = entry.text.replace(/\s+/g, " ").trim();
  }
  return lines.filter((entry) => entry.text || entry.item);
}

/** The same entries for a code block's text, read as Markdown: an issue imported from the old
 * account keeps its whole original body, Acceptance section included, in one. */
function markdownLines(text) {
  let fenced = false;
  return text.split("\n").flatMap((raw) => {
    if (/^\s*(?:```|~~~)/.test(raw)) { fenced = !fenced; return []; }
    const [, indent, mark, rest] = raw.match(/^(\s*)(#{1,6}\s|[-*+]\s|\d+[.)]\s)?\s*(.*)$/);
    if (fenced || !rest) return [];
    const heading = mark?.[0] === "#" ? mark.trim().length : 0, item = Boolean(mark) && !heading;
    return { text: rest.replace(/^\*\*/, ""), item, depth: item ? (indent.length < 2 ? 1 : 2) : 0, heading, code: false, bold: rest.startsWith("**") };
  });
}

/** How many criteria an issue states: the top-level list items of its Acceptance sections, counted
 * on from one section to the next, those in code blocks last. A section with text and no list is
 * one criterion. */
export function countCriteria(html) {
  const lines = visibleLines(html);
  return [lines, ...lines.filter((line) => line.code).map((line) => markdownLines(line.text))].reduce((sum, part) => sum + countIn(part), 0);
}

function countIn(lines) {
  let count = 0, level = 0, items = 0, text = false;
  const end = () => { if (level) count += items || Number(text); level = 0; };
  for (const line of lines) {
    // A bold label ("**Acceptance:** …") ranks below every heading, so it cannot cut a headed section short.
    const label = !line.code && !line.depth && !line.heading;
    const rank = line.heading || (label && line.bold ? 7 : 0);
    if (rank && rank <= level) end();
    if (level) {
      if (line.item && line.depth === 1) items++;
      else text = true;
    } else if (/^acceptance\b/i.test(line.text) && (rank || (label && /^[^.]*:/.test(line.text)))) {
      level = rank || 7;
      items = 0;
      text = !line.heading;
    }
  }
  end();
  return count;
}

function section(lines, title) {
  let level = 0;
  return lines.filter((line) => {
    if (line.heading && (!level || line.heading <= level)) {
      level = title.test(line.text) ? line.heading : 0;
      return false;
    }
    return level && !line.code;
  });
}

// GitHub acts on these whatever surrounds them: "does not close #5" closes #5.
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s*(?:(?:[\w.-]+\/[\w.-]+)?#|gh-|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/)\d/i;
// `Completed: #N` is the line .claude/agents/sweep-executor.md writes for an issue the change finishes.
const REFERENCE = /\b(refs|part of|completed:) #(\d+)/gi;
const REMAINDER = /\bremainder: #(\d+)/gi;
const DISPOSITION = /^#(\d+)(?:\.(\d+))?: (?:(met|question|no acceptance section) (?:—|–|--?) (.+)|(split|not in this PR) (?:→|->) (#\d.*))$/i;
const numbers = (text) => [...text.matchAll(/(?<![\w/-])#(\d+)/g)].map((m) => Number(m[1]));

export async function check({ api, repo, number, token }) {
  const problems = [], notes = [];
  const get = async (path) => {
    const response = await fetch(`${api}/repos/${repo}/${path}`, {
      redirect: "manual",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github.full+json", "x-github-api-version": "2022-11-28" },
    });
    // Moved to another repository, never filed, or deleted: none is an issue here.
    if ([301, 404, 410].includes(response.status)) return null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
    return response.json();
  };
  const cache = new Map();
  const issue = (n) => cache.get(n) ?? cache.set(n, get(`issues/${n}`)).get(n);
  const mustBeOpen = async (where, n) => {
    const found = await issue(n);
    if (!found) problems.push(`${where} cites #${n}, which does not exist.`);
    else if (found.pull_request) problems.push(`${where} cites #${n}, which is a pull request, not an issue.`);
    else if (found.state !== "open") problems.push(`${where} cites #${n}, which is closed.`);
  };

  const pr = await issue(number);
  if (!pr?.pull_request) throw new Error(`#${number} is not a pull request`);
  // Operator decision, 2026-12-31. Only GitHub sets these two fields. Everything else that says
  // Dependabot (branch, title, description, commit author) is the contributor's to write. The
  // closing-keyword check is waived too: the description quotes upstream changelogs ("fixes #123").
  if (pr.user?.login === "dependabot[bot]" && pr.user.type === "Bot") {
    return { problems, notes: ["Exempt: GitHub reports this pull request's author as the bot dependabot[bot], which references no issue here."] };
  }
  const lines = visibleLines(pr.body_html);

  // The squash commit carries every branch commit's message onto the default branch.
  const commits = [];
  for (let page = 1, batch; page === 1 || batch.length === 100; page++) {
    batch = await get(`pulls/${number}/commits?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error("Invalid GitHub commits page");
    commits.push(...batch);
  }
  if (commits.length >= 250) problems.push("GitHub lists at most 250 commits of a pull request, so their messages cannot all be read.");
  const texts = [["The title", pr.title], ["The description", [pr.body, ...lines.map((line) => line.text)].join("\n")], ...commits.map((c) => [`Commit ${c.sha.slice(0, 8)}`, c.commit.message])];
  for (const [where, text] of texts) {
    if (CLOSING.test(text)) problems.push(`${where} has a closing keyword before an issue number. GitHub would close the issue on merge, even from "does not close": write \`refs #N\` or \`part of #N\`.`);
  }

  // The Issues section: references, one disposition per criterion, and prose that names no issue.
  const issues = section(lines, /^issues$/i);
  const partial = new Map(), given = new Map();
  for (const { text } of issues) {
    if (/^#\d/.test(text)) {
      const [, n, k, verdict, detail, target, targets] = text.match(DISPOSITION) ?? [];
      const id = text.match(/^#\d+(?:\.\d+)?/)[0], word = (verdict ?? target)?.toLowerCase();
      if (!word || (word === "no acceptance section") === Boolean(k)) {
        problems.push(`The line for ${id} is not one of the forms in the pull request template.`);
        continue;
      }
      const key = k ? `${Number(n)}.${Number(k)}` : `${Number(n)}`;
      if (given.has(key)) problems.push(`#${key} has more than one line.`);
      given.set(key, { word, issue: Number(n), criterion: Number(k ?? 0) });
      if (detail && detail.replace(/\s/g, "").length < 10) problems.push(`#${key}: "${word}" needs its evidence, question or reason (10 or more characters).`);
      for (const m of targets ? numbers(targets) : []) {
        if (word === "split" && m === Number(n)) problems.push(`#${key} is split to its own issue.`);
        else await mustBeOpen(`#${key}`, m);
      }
      continue;
    }
    for (const [, kind, n] of text.matchAll(REFERENCE)) {
      const part = kind.toLowerCase() === "part of";
      if (partial.has(Number(n)) && partial.get(Number(n)) !== part) problems.push(`#${n} is referenced both as finished (\`refs\`) and as \`part of\`: choose one.`);
      partial.set(Number(n), part);
    }
    for (const [, n] of text.matchAll(REMAINDER)) await mustBeOpen("A remainder", Number(n));
    const stray = text.replace(REFERENCE, "").replace(REMAINDER, "").match(/#\d+/);
    if (stray) problems.push(`The Issues section names ${stray[0]} without \`refs\` or \`part of\` in front of it. Write one for each issue; an issue named only for context belongs in another section.`);
  }
  if (!partial.size && !issues.some((line) => /^none\b/i.test(line.text))) problems.push('The "## Issues" section must reference an issue (`refs #N`, `part of #N`) or say `None`.');
  for (const [, , n] of lines.filter((line) => !line.code && !issues.includes(line)).flatMap((line) => [...line.text.matchAll(REFERENCE)])) {
    if (!partial.has(Number(n))) problems.push(`#${n} is referenced outside the Issues section only: list it there too.`);
  }

  for (const [n, part] of partial) {
    const found = await issue(n);
    if (!found) { problems.push(`The Issues section references #${n}, which does not exist.`); continue; }
    const count = found.pull_request ? 0 : countCriteria(found.body_html);
    if (found.pull_request) notes.push(`#${n} is a pull request: it has no criteria to account for.`);
    else if (count) notes.push(`#${n}: ${count} acceptance criteria.`);
    else {
      notes.push(`#${n}: no acceptance section.`);
      if (!given.has(`${n}`)) problems.push(`#${n} has no acceptance section: say so and what was checked instead (\`#${n}: no acceptance section — <what>\`).`);
    }
    for (let k = 1; k <= count; k++) {
      const line = given.get(`${n}.${k}`);
      if (!line) problems.push(`#${n}.${k} has no line in the Issues section (#${n} states ${count} criteria).`);
      else if (line.word === "not in this pr" && !part) problems.push(`#${n}.${k} is "not in this PR", but #${n} is referenced as finished: write \`part of #${n}\`, or split the criterion to its own issue.`);
    }
    for (const line of given.values()) {
      if (line.issue !== n) continue;
      if (line.word === "no acceptance section") {
        if (count || found.pull_request) problems.push(`#${n} is said to have no acceptance section, but it ${count ? `states ${count} criteria` : "is a pull request"}.`);
      } else if (line.criterion < 1 || line.criterion > count) problems.push(`#${n}.${line.criterion} is not a criterion of #${n}, which states ${count}.`);
    }
  }
  for (const n of new Set([...given.values()].map((line) => line.issue))) {
    if (!partial.has(n)) problems.push(`#${n} has disposition lines but no \`refs #${n}\` or \`part of #${n}\` in the Issues section.`);
  }

  for (const { text } of section(lines, /^(?:follow-?ups?|not in scope)\b/i)) {
    for (const n of numbers(text)) await mustBeOpen("The follow-ups section", n);
  }
  return { problems: [...new Set(problems)], notes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repo, ATC_PR_NUMBER: number, GH_TOKEN: token } = process.env;
  if (!api || !repo || !token || !/^[1-9]\d*$/.test(number ?? "")) throw new Error("GITHUB_API_URL, GITHUB_REPOSITORY, ATC_PR_NUMBER and GH_TOKEN are required");
  const { problems, notes } = await check({ api, repo, number: Number(number), token });
  for (const note of notes) console.log(note);
  for (const problem of problems) console.error(`ERROR: ${problem}`);
  if (problems.length) {
    console.error("Edit the pull request's description, then re-run this job: a re-run reads the new text.");
    process.exitCode = 1;
  } else console.log("OK: every acceptance criterion is accounted for.");
}
