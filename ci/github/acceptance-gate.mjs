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
 * account keeps its whole original body, Acceptance section included, in one. Null when a fence in
 * it has no partner: which lines are code, and so which are criteria, is then a guess.
 * content is the column where the last top-level bullet's text starts. After a blank line, or when
 * it opens another block (a fence, rule, quote, table or tag), a line left of it is not the bullet's. */
function markdownLines(text) {
  let fence = "", unpaired = false, content = 0, gap = false;
  const lines = text.split("\n").flatMap((written) => {
    // A rule may have spaces in it, "- - -" or "* * *": without them it is not read as a bullet.
    const raw = written.replace(/^(\s*)([-*])(?:\s*\2){2,}\s*$/, "$1---");
    const [, ticks, info] = raw.match(/^\s*(`{3,}(?!.*`)|~{3,})(.*)$/) ?? [];
    const [, indent, mark, rest] = raw.match(/^(\s*)(#{1,6}\s|[-*+]\s|\d+[.)]\s)?\s*(.*)$/);
    if (ticks && !fence) {
      fence = ticks;
      gap = true;
      if (indent.length < content) content = 0;
      return [];
    }
    if (ticks?.startsWith(fence)) {
      // "```bash" inside an open "```" opens a second block: the first was never closed.
      if (info.trim()) unpaired = true;
      fence = "";
      return [];
    }
    if (!rest) gap = true;
    if (fence || !rest) return [];
    const heading = mark?.[0] === "#" ? mark.trim().length : 0, item = Boolean(mark) && !heading;
    const depth = item ? (indent.length < 2 ? 1 : 2) : 0;
    if (depth === 1) content = raw.length - rest.length;
    else if (heading || (!item && indent.length < content && (gap || /^(?:[-_=>|<]|\*{3})/.test(rest)))) content = 0;
    gap = false;
    return { text: rest.replace(/^\*\*/, ""), item, depth, heading, code: false, bold: rest.startsWith("**"), inItem: content > 0 };
  });
  return fence || unpaired ? null : lines;
}

// "(1) …; (2) …", "a) … b) …" or "i. … ii. …", but not "either (a) … or (b) …", which is one
// criterion, nor the calls "f(a)" and "f(b)".
const MARKS = [["1", "2"], ["a", "b"], ["i", "ii"]].map(([first, second]) => `(?<![\\w.]|\\beither:?\\s\\(?)${first}(?:\\)|\\.\\s)[\\s\\S]*?(?<!\\w\\(|[\\w.])${second}(?:\\)|\\.\\s)`).join("|");
const ENUMERATED = new RegExp(MARKS, "i");
// At the start of a bullet: behind a space (a bullet whose text is a paragraph), a task box, bold marks or a label.
const LEADING = new RegExp(`^(?:[\\s*]|\\[[ x]\\])*(?:[^.:]{1,60}:[\\s*]*)?\\(?(?:${MARKS})`, "i");

const BULLETS = 'each criterion is a top-level bullet under a "## Acceptance" heading';

/** How many criteria an issue states: the top-level list items of its Acceptance sections, counted
 * on from one section to the next, those in code blocks last. A section that is one paragraph is
 * one criterion. `unclear` says why the count cannot be trusted: a criterion missed here is one
 * nobody is asked about, so the gate refuses rather than guess. Each reason ends with its remedy. */
export function readCriteria(html) {
  const lines = visibleLines(html);
  let count = 0, unclear = "";
  for (const part of [lines, ...lines.filter((line) => line.code && /acceptance/i.test(line.text)).map((line) => markdownLines(line.text))]) {
    if (!part) {
      unclear = "a code fence inside its code block is never closed. Edit that issue to close it";
      continue;
    }
    // level: 0 outside a section, 1-6 under a heading, 7 under a label ("**Acceptance:** …").
    let level = 0, items = [], prose = [], otherLabel = false;
    const end = () => {
      if (level && ENUMERATED.test(prose.join(" "))) unclear = `a paragraph numbers or letters them. Edit that issue so that ${BULLETS}. A note goes after the list and starts with "Note:"; alternatives are written "either (a) … or (b) …", with "either" directly before the first mark`;
      // In a list of several, marks inside a bullet's sentence are its detail, as a nested list is.
      else if (level && items.some((item) => (items.length > 1 ? LEADING : ENUMERATED).test(item))) unclear = "one bullet numbers or letters several. Edit that issue to give each its own bullet, or reword that bullet";
      else if (level && !items.length && prose.length > 1) unclear = `the section has several paragraphs and no list. Edit that issue so that ${BULLETS}`;
      if (level) count += items.length || Number(prose.length > 0);
      level = 0;
    };
    for (const line of part) {
      const paragraph = !line.code && !line.depth && !line.heading;
      // "Acceptance evidence: …" after a labelled list is no criterion, but what it says is checked for
      // numbering with the lines after it. As a heading it starts a section like any other.
      if (level === 7 && items.length && paragraph && /^acceptance evidence\**\s*:/i.test(line.text)) {
        if (line.inItem) items.push(`${items.pop()} ${line.text}`);
        else prose.push(line.text);
        otherLabel = false;
        continue;
      }
      const starts = /^acceptance\b/i.test(line.text) && (line.heading || (paragraph && (line.bold || /^[^.]*:/.test(line.text))));
      if (line.heading ? line.heading <= level : starts && level === 7) end();
      if (!level) {
        if (!starts) continue;
        const rest = line.heading ? "" : line.text.replace(/^[^.:]*[.:]?\**:?\s*/, "");
        [level, items, prose, otherLabel] = [line.heading || 7, [], rest ? [rest] : [], false];
      } else if (line.item && line.depth === 1) {
        items.push(line.text);
        if (otherLabel) unclear = `another label follows them, and a list follows that. Edit that issue so that ${BULLETS}, and the other list is under a heading of its own`;
      } else if (items.length && !line.item && (line.depth === 1 || line.inItem)) {
        items.push(`${items.pop()} ${line.text}`);
      } else if (!line.depth) {
        // Under a label, a later "Why deferred: …" paragraph is not a criterion; other bold text may be one.
        // "(2) import: …" is the next of a numbered paragraph, not a label.
        if (level === 7 && /^(?!\(?\w{1,3}\))[^.:]{1,60}:/.test(line.text)) otherLabel = true;
        else if (level === 7 && line.bold && !otherLabel) unclear = `a bold paragraph follows them, which may be one more or the end of them. Edit that issue so that ${BULLETS}`;
        else if (!otherLabel && !(items.length && /^notes?\**\s*:/i.test(line.text))) prose.push(line.text);
      }
    }
    end();
  }
  if (!count && !unclear && lines.some((line) => /acceptance/i.test(line.text))) unclear = `its text mentions acceptance, but no Acceptance section states any. If it has none, take the word out of its text; otherwise edit it so that ${BULLETS}`;
  return { count, unclear };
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

// GitHub acts on these whatever surrounds them: "does not close #5" closes #5. The last group is
// the rest of a disposition line, whose #N GitHub links as well.
const CLOSING = /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s*(?:(?:[\w.-]+\/[\w.-]+)?#|gh-|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/)(\d+)(\.\d+\s*:)?/gi;
// `Completed: #N` is the line .claude/agents/sweep-executor.md writes for an issue the change finishes.
const REFERENCE = /\b(refs:?|part of:?|completed:|implements:?)\s*#(\d+)/gi;
const INVISIBLE = /[\s\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu;
// Elsewhere "refs #1, #2" references both; the Issues section refuses that form.
const REFERENCES = new RegExp(`${REFERENCE.source}(?:[^\\S\\n]*(?:(?:[,;&+/]|and\\b)\\s*)*#\\d+)*`, "gi");
const referenced = (text) => [...text.matchAll(REFERENCES)].flatMap(([list]) => [...list.matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
const REMAINDER = /\bremainder: #(\d+)/gi;
const DISPOSITION = /^#(\d+)(?:\.(\d+))?: (?:(met|question|no acceptance section) (?:—|–|--?) (.+)|(split|not in this PR) (?:→|->) (#\d.*))$/i;
const numbers = (text) => [...text.matchAll(/(?<![\w/-])#(\d+)/g)].map((m) => Number(m[1]));

export async function check({ api, repo, number, token }) {
  const problems = [], notes = [], moved = new Set();
  const get = async (path) => {
    const response = await fetch(`${api}/repos/${repo}/${path}`, {
      redirect: "manual",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github.full+json", "x-github-api-version": "2022-11-28" },
    });
    // Moved to another repository, never filed, or deleted: none is an issue here.
    if (response.status === 301) moved.add(path);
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
    for (const [, keyword, n, disposition] of text.matchAll(CLOSING)) {
      problems.push(`${where} has the closing keyword "${keyword.toLowerCase()}" before #${n}. ${disposition
        ? `The text before a \`#${n}.k:\` line ends in that word, and GitHub links the #${n} in the line, so it may close the issue on merge: end that text with another word or a full stop.`
        : "GitHub may close the issue on merge, even from \"does not close\" (and this check does not exempt backticks): write `refs #N` or `part of #N`."}`);
    }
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
      if (detail && [...detail.replace(INVISIBLE, "")].length < 10) problems.push(`#${key}: "${word}" needs its evidence, question or reason (10 or more visible characters).`);
      for (const m of targets ? numbers(targets) : []) {
        if (word === "split" && m === Number(n)) problems.push(`#${key} is split to its own issue.`);
        else await mustBeOpen(`#${key}`, m);
      }
      continue;
    }
    for (const [, kind, n] of text.matchAll(REFERENCE)) {
      const part = /^part/i.test(kind);
      if (partial.has(Number(n)) && partial.get(Number(n)) !== part) problems.push(`#${n} is referenced both as finished (\`refs\`) and as \`part of\`: choose one.`);
      partial.set(Number(n), part);
    }
    for (const [, n] of text.matchAll(REMAINDER)) await mustBeOpen("A remainder", Number(n));
    const stray = text.replace(REFERENCE, "").replace(REMAINDER, "").match(/#\d+/);
    if (stray) problems.push(`The Issues section names ${stray[0]} without \`refs\` or \`part of\` in front of it. Write one for each issue; an issue named only for context belongs in another section.`);
  }
  const none = issues.some((line) => /^none\s*(?:$|[^\s\w])/i.test(line.text));
  if (none && partial.size) problems.push("The Issues section says `None` and references an issue: remove one of them.");
  for (const [where, text] of texts.filter(([where]) => where !== "The description")) {
    for (const n of referenced(text)) {
      if (partial.has(n)) continue;
      // Listing a number that is no issue fails below, so no edit of the description could clear a refusal.
      const title = where === "The title";
      if (title || await issue(n)) problems.push(`${where} references #${n}, but the Issues section does not. ${title ? "Take it out of the title, or list it there" : "Changing a pushed message means rewriting history, so list the issue there instead"}: \`refs #${n}\` and a line for each of its criteria. If work on it remains, write \`part of #${n}\`, and \`#${n}.k: not in this PR → #M\` (M: an open issue) for each criterion not done here.`);
      else if (moved.has(`issues/${n}`)) problems.push(`${where} references #${n}, which was moved to another repository, so its criteria cannot be read. Move the change to a new branch whose commits do not reference it.`);
      else notes.push(`${where} references #${n}, which does not exist: nothing to account for.`);
    }
  }
  if (!partial.size && !none) problems.push('The "## Issues" section must reference an issue (`refs #N`, `part of #N`) or say `None` (alone, or followed by punctuation).');
  for (const n of lines.filter((line) => !line.code && !issues.includes(line)).flatMap((line) => referenced(line.text))) {
    if (!partial.has(n)) problems.push(`#${n} is referenced outside the Issues section only: list it there too.`);
  }

  for (const [n, part] of partial) {
    const found = await issue(n);
    if (!found) { problems.push(`The Issues section references #${n}, which does not exist.`); continue; }
    const { count, unclear } = found.pull_request ? { count: 0, unclear: "" } : readCriteria(found.body_html);
    if (unclear) {
      problems.push(`The acceptance criteria of #${n} cannot be counted: ${unclear}. Then re-run this job.`);
      continue;
    }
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
