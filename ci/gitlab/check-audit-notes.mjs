import { readFileSync } from "node:fs";

const [file, hash, head, required] = process.argv.slice(2);
if (!/^[a-f0-9]{64}$/.test(hash ?? "") || !/^[a-f0-9]{40}$/.test(head ?? "")) {
  throw new Error("Audit verification requires the exact diff and head.");
}
// GitLab writes system notes itself (commit lists, title changes) and they always read as
// edited, so they can carry neither a marker nor a dismissal.
const notes = readFileSync(file, "utf8").trim().split("\n").filter(Boolean).flatMap(line => {
  const page = JSON.parse(line);
  if (!Array.isArray(page)) throw new Error("Invalid GitLab notes page");
  return page;
}).filter(note => note.system !== true);
const linesOf = note => (typeof note.body === "string" ? note.body.split(/\r?\n/) : []);
// A current marker proves the audit ran on this exact revision, not that it passed: every
// must-fix finding in EVERY current note must be fixed (a new revision and audit) or
// dismissed with a recorded reason (#631). Re-posting until one note says clean is not a pass.
// GitLab keeps no record of an edit's content, so an edited marker or dismissal is not evidence.
const unedited = note => typeof note.created_at === "string" && note.created_at === note.updated_at;
const reasonOk = line => {
  const m = line.match(/^Reason: (pre-existing|false positive): (.*)$/);
  return Boolean(m) && m[2].replace(/\s/g, "").length >= 10 && (m[1] === "false positive" || /#[1-9][0-9]*\b/.test(m[2]));
};
const errors = [];
const missing = [];
// Checked over every note, not only current ones: editing a blocking note's marker line to
// another revision would otherwise take it out of the current set without a trace.
for (const note of notes) {
  const auditLike = linesOf(note).some(l => /^<!-- (?:d091-audit|prepr-audit|defect-audit|audit-dismiss):v1 /.test(l) || l.includes("🚨"));
  if (auditLike && !unedited(note)) errors.push(`note ${note.id} is an audit or dismissal note that was edited after posting (or has no timestamps); an edit cannot be undone, so escalate to the operator`);
}
// Which markers must EXIST depends on the diff (a doc-only MR needs prepr only) and on whether the
// defect review has run on this MR (below), but a blocker in any current note always counts.
const requiredPrefixes = required ? required.split(",") : ["d091-audit:v1", "prepr-audit:v1"];
// Once the defect review has run on an MR, at any revision, it is required at every later one:
// otherwise a new head would silently drop its open blockers instead of carrying them forward.
if (notes.some(note => (linesOf(note)[0] ?? "").startsWith("<!-- defect-audit:v1 "))) requiredPrefixes.push("defect-audit:v1");
for (const prefix of ["d091-audit:v1", "prepr-audit:v1", "defect-audit:v1"]) {
  const marker = new RegExp(`^<!-- ${prefix} diff:${hash} head:${head} must-fix:(0|[1-9][0-9]*) -->$`);
  // Only the first line counts: the publisher writes the marker there, and a report that merely
  // quotes another auditor's marker line must not stand in for that audit.
  const current = notes.flatMap(note => {
    const line = linesOf(note)[0];
    return line !== undefined && marker.test(line) ? [{ note, mustFix: Number(line.match(marker)[1]) }] : [];
  });
  if (!current.length) { if (requiredPrefixes.includes(prefix)) missing.push(prefix); continue; }
  for (const { note, mustFix } of current) {
    if (!unedited(note)) continue;
    const flagged = linesOf(note).filter(l => l.includes("🚨"));
    const blockers = flagged.filter(l => l.startsWith("- 🚨")).length;
    if (blockers !== flagged.length) {
      errors.push(`${prefix} note ${note.id} has a 🚨 line not written as "- 🚨 …", so its must-fix count cannot be trusted`);
      continue;
    }
    if (blockers !== mustFix) {
      errors.push(`${prefix} note ${note.id} declares must-fix:${mustFix} but lists ${blockers} 🚨 findings`);
      continue;
    }
    const status = linesOf(note).filter(l => l.startsWith("**Status**:"));
    const declared = status.length === 1 && status[0].match(/^\*\*Status\*\*: (?:clean\b|([1-9][0-9]*) must-fix\b)/);
    if (!declared || Number(declared[1] ?? 0) !== mustFix) {
      errors.push(`${prefix} note ${note.id} has no single Status line agreeing with must-fix:${mustFix}`);
      continue;
    }
    for (let k = 1; k <= mustFix; k++) {
      const tag = `<!-- audit-dismiss:v1 note:${note.id} finding:${k} -->`;
      const dismissed = notes.some(d => {
        const lines = linesOf(d);
        return lines.length === 2 && lines[0] === tag && reasonOk(lines[1]);
      });
      if (!dismissed) errors.push(`${prefix} note ${note.id} must-fix finding ${k} is neither fixed nor dismissed`);
    }
  }
}
if (missing.length) errors.unshift(`missing exact-diff/head GitLab MR audits: ${missing.join(", ")}`);
if (errors.length) {
  for (const error of errors) console.error(`ERROR: ${error}`);
  process.exit(1);
}
console.log(`Audit markers match MR head ${head} and diff ${hash}; no open must-fix findings.`);
