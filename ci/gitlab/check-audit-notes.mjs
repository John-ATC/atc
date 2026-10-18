import { readFileSync } from "node:fs";

const [file, hash, head, required] = process.argv.slice(2);
if (!/^[a-f0-9]{64}$/.test(hash ?? "") || !/^[a-f0-9]{40}$/.test(head ?? "")) {
  throw new Error("Audit verification requires the exact diff and head.");
}
const notes = readFileSync(file, "utf8").trim().split("\n").filter(Boolean).flatMap(line => {
  const page = JSON.parse(line);
  if (!Array.isArray(page)) throw new Error("Invalid GitLab notes page");
  return page;
});
// Which markers are required is decided by the caller: a doc-only MR needs prepr only.
const missing = (required ? required.split(",") : ["d091-audit:v1", "prepr-audit:v1"]).filter(prefix =>
  !notes.some(note => typeof note.body === "string" && note.body.split(/\r?\n/).includes(
    `<!-- ${prefix} diff:${hash} head:${head} -->`,
  )),
);
if (missing.length) {
  console.error(`ERROR: missing exact-diff/head GitLab MR audits: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`Audit markers match MR head ${head} and diff ${hash}.`);
