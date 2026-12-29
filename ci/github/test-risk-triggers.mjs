// Tests for the risk-trigger list and the gate rule that reads it (#767). Each case names the
// failure it exists to prevent. Loaded by test-github-port.mjs; also runs alone:
// node ci/github/test-risk-triggers.mjs
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { TRIGGERS, readChange, riskTriggers } from "./risk-triggers.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(path.join(tmpdir(), "atc-risk-triggers-"));
const file = (path_, status = "M", added = [], removed = [], binary = false) => ({ path: path_, status, added, removed, binary });
const ids = (...files) => riskTriggers(files).map((t) => t.id);
// Document names are assembled, never quoted: classification_guard records any code file
// holding a quoted document path as that document's reader.
const md = (stem) => `${stem}.md`;

try {
  // --- one case per trigger: a risky change the list misses merges without the defect review ----
  const quiet = file("apps/main/src/lib/format.ts", "M", ["export const a = 1;"]);
  assert.deepEqual(ids(quiet), [], "an ordinary edit must not ask for the review, or the rule costs a review on every PR");
  const cases = {
    "sql": [file("apps/main/supabase/migrations/20261229000000_add_table.sql", "A"), file("scripts/staging-fixups.sql"), file("db/schema-snapshot.sql", "D")],
    "new-api-route": [file("apps/main/src/app/api/bookings/[id]/route.ts", "A"), file("apps/rag/src/app/api/route.ts", "A")],
    "inngest-function": [file("apps/main/src/inngest/new-sweep.ts", "A"), file("apps/main/src/lib/jobs.ts", "M", ["export const job = inngest.createFunction({ id: 'x' }, …"])],
    "cron-handler": [file("apps/main/vercel.json", "M", ['    { "path": "/api/cron/new", "schedule": "*/5 * * * *" }'])],
    "webhook-verification": [
      file("apps/main/src/lib/stripe.ts", "M", ["const event = stripe.webhooks.constructEvent(body, sig, secret);"]),
      file("apps/main/src/lib/hook.ts", "M", [], ["if (!verifyResendSignature(req)) return unauthorized();"]),
      file("apps/main/src/lib/hook.ts", "M", ["const given = req.headers.get('x-webhook-signature');"]),
    ],
    "idempotency": [file("apps/main/src/lib/pay.ts", "M", ["await insertIdempotencyRow(key);"]), file("apps/main/src/lib/pay.ts", "M", [], ["  idempotency_key: key,"])],
    "state-machine": [
      file("apps/main/src/lib/booking.ts", "M", ["await progressTo(booking, 'confirmed');"]),
      file("apps/main/src/lib/quote.ts", "M", [], ["assertValidQuoteTransition(from, to);"]),
    ],
    "service-role": [file("apps/main/src/app/admin/page.tsx", "M", ["const db = createServiceRoleClient();"]), file("scripts/backfill.ts", "A", ["const key = process.env.SUPABASE_SERVICE_ROLE_KEY;"])],
    "unreadable": [file("apps/main/src/lib/blob.bin", "M", [], [], true), file("apps/main/src/lib/link.ts", "T")],
  };
  assert.deepEqual(Object.keys(cases), TRIGGERS.map((t) => t.id), "every trigger in the list needs a case here");
  for (const [id, hits] of Object.entries(cases)) for (const hit of hits) assert.ok(ids(hit).includes(id), `${id} must fire on ${JSON.stringify(hit)}`);
  // A cron handler is a new route too: both names must show, so the log says why.
  assert.deepEqual(ids(file("apps/main/src/app/api/cron/new/route.ts", "A")), ["new-api-route", "cron-handler"]);

  // --- what must NOT fire: each of these would put the review on changes that carry no risk ----
  assert.deepEqual(ids(file("apps/main/src/app/api/bookings/route.ts", "M", ["return ok();"])), [], "editing an existing route is not a new route");
  assert.deepEqual(ids(file("apps/main/test/pay.test.ts", "A", ["await progressTo(b, 'x'); createServiceRoleClient(); // idempotency"])), [], "a test-only change adds no production path");
  assert.deepEqual(ids(file(md("docs/runbooks/x"), "M", ["Call progressTo( and check the stripe-signature header for idempotency."])), [], "a document describing risky code is not risky code");
  assert.deepEqual(ids(file("apps/main/src/lib/a.ts", "M", [], ["const db = createServiceRoleClient();"])), [], "removing a service-role client adds no service-role path");
  assert.deepEqual(ids(file("apps/main/public/logo.png", "A", [], [], true)), [], "an image is an asset, not an unread code change");

  // --- readChange: the lines the triggers read must be the real ones ----
  const repo = path.join(tmp, "repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", ...args], { cwd: repo, encoding: "utf8" }).trim();
  const write = (name, text) => { mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); writeFileSync(path.join(repo, name), text); };
  const commit = (message) => { git("add", "-A"); git("commit", "-qm", message); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "feature/risk");
  write("apps/main/src/lib/old name.ts", "export const a = 1;\n");
  write("apps/main/src/lib/note.ts", "-- progressTo(x)\nkeep\n");
  const first = commit("Base");
  // A path with a space, a rename, and a removed line that reads "--- …" in the diff: each one
  // skipped or misnamed would be a risky line the triggers never saw.
  git("mv", "apps/main/src/lib/old name.ts", "apps/main/src/lib/new name.ts");
  write("apps/main/src/lib/note.ts", "keep\n++ createServiceRoleClient()\n");
  write("apps/main/src/lib/data.bin", Buffer.from([0, 1, 2, 0]));
  const second = commit("Change");
  const change = readChange(first, second, repo);
  assert.deepEqual(change.map((f) => [f.status, f.path, f.binary]), [
    ["A", "apps/main/src/lib/data.bin", true],
    ["A", "apps/main/src/lib/new name.ts", false],
    ["M", "apps/main/src/lib/note.ts", false],
    ["D", "apps/main/src/lib/old name.ts", false],
  ]);
  const note = change.find((f) => f.path.endsWith("note.ts"));
  assert.deepEqual([note.removed, note.added], [["-- progressTo(x)"], ["++ createServiceRoleClient()"]], "a content line that looks like a file header is still content");
  assert.deepEqual(riskTriggers(change).map((t) => t.id), ["state-machine", "service-role", "unreadable"]);
  const cli = (...args) => execFileSync("node", [path.join(root, "ci/github/risk-triggers.mjs"), ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.match(cli(first, second), /\nrisk-triggers: hit\n$/);
  assert.equal(cli(first, first), "unreadable: (the whole diff)\nrisk-triggers: hit\n", "a change that could not be read must count as a trigger");
  assert.equal(cli("0".repeat(40), second), "unreadable: (the whole diff)\nrisk-triggers: hit\n", "a base git cannot find must count as a trigger");
  assert.equal(cli("--list").trim().split("\n").length, TRIGGERS.length);

  // --- the gate: the real ci/github/verify-audit-markers.sh on a fixture pull request ----
  const gateRepo = path.join(tmp, "gate");
  const g = (...args) => execFileSync("git", ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", ...args], { cwd: gateRepo, encoding: "utf8" }).trim();
  const put = (name, text) => { mkdirSync(path.dirname(path.join(gateRepo, name)), { recursive: true }); writeFileSync(path.join(gateRepo, name), text); };
  const push = (message) => { g("add", "-A"); g("commit", "-qm", message); return g("rev-parse", "HEAD"); };
  for (const name of ["ci/github/verify-audit-markers.sh", "ci/github/pr-notes.sh", "ci/github/risk-triggers.mjs",
    "ci/gitlab/assert-git-metadata.sh", "ci/gitlab/require-vars.sh", "ci/gitlab/check-protected-paths.sh",
    "ci/gitlab/verify-audit-markers.sh", "ci/gitlab/audit-diff-hash.sh", "ci/gitlab/check-audit-notes.mjs"]) {
    mkdirSync(path.dirname(path.join(gateRepo, name)), { recursive: true });
    cpSync(path.join(root, name), path.join(gateRepo, name));
  }
  put(".gitlab/CODEOWNERS", "/.gitlab/CODEOWNERS @owner\n");
  put("apps/main/src/lib/a.ts", "export const a = 1;\n");
  g("init", "-q", "-b", "feature/gate");
  const base = push("Base");

  let pull = {}, comments = [];
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const page = new URL(req.url, "http://x").searchParams.get("page");
    res.end(JSON.stringify(req.url.includes("/comments") ? (page === "1" ? comments : []) : pull));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const gate = async (from, head, markers) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: "test-token", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
      GITHUB_REPOSITORY: "o/r", CI_MERGE_REQUEST_IID: "7", CI_MERGE_REQUEST_DIFF_BASE_SHA: from, CI_COMMIT_SHA: head };
    const hash = execFileSync("bash", ["ci/gitlab/audit-diff-hash.sh"], { cwd: gateRepo, env, encoding: "utf8" }).trim();
    pull = { head: { sha: head } };
    comments = markers.map((prefix, id) => ({ id: id + 1, author_association: "OWNER", created_at: "2026-12-29T00:00:00Z", updated_at: "2026-12-29T00:00:00Z",
      body: `<!-- ${prefix} diff:${hash} head:${head} must-fix:0 -->\n**Status**: clean` }));
    return run("bash", ["ci/github/verify-audit-markers.sh"], { cwd: gateRepo, env }).then((r) => ({ ok: true, text: r.stdout + r.stderr }), (e) => ({ ok: false, text: e.stdout + e.stderr }));
  };
  const usual = ["d091-audit:v1", "prepr-audit:v1"];
  try {
    // The introducing change: no base copy of the list, so the head's own copy judges it.
    put("apps/main/src/lib/a.ts", "export const a = 2;\n");
    const plain = push("Ordinary edit");
    let result = await gate(base, plain, usual);
    assert.ok(result.ok, `an ordinary edit with its two audits must pass:\n${result.text}`);
    assert.match(result.text, /risk-triggers: none/);

    // The case #767 exists for: a migration nobody ran the defect review on.
    put("apps/main/supabase/migrations/20261229000000_add_table.sql", "create table t (id int);\n");
    const migration = push("Add a migration");
    result = await gate(base, migration, usual);
    assert.ok(!result.ok, "a migration without the defect review must fail the gate");
    assert.match(result.text, /sql: apps\/main\/supabase\/migrations\/20261229000000_add_table\.sql/);
    assert.match(result.text, /missing exact-diff\/head GitLab MR audits: defect-audit:v1/);
    result = await gate(base, migration, [...usual, "defect-audit:v1"]);
    assert.ok(result.ok, `the same migration with the defect review must pass:\n${result.text}`);

    // From here the list exists at the base, and the base copy judges the pull request: a branch
    // that empties its own list must still be held to the old one.
    g("checkout", "-q", "-b", "feature/later");
    const laterBase = g("rev-parse", "HEAD");
    put("ci/github/risk-triggers.mjs", 'console.log("risk-triggers: none");\n');
    put("apps/main/supabase/migrations/20261230000000_more.sql", "create table u (id int);\n");
    const loosened = push("Loosen the list and add a migration");
    result = await gate(laterBase, loosened, usual);
    assert.ok(!result.ok, "a pull request must not be able to loosen the list that judges it");
    assert.match(result.text, /missing exact-diff\/head GitLab MR audits: defect-audit:v1/);

    // A list that answers nothing must stop the gate, not read as "no trigger".
    g("checkout", "-q", "-b", "feature/silent", laterBase);
    put("ci/github/risk-triggers.mjs", "// prints nothing\n");
    const silentBase = push("A list that prints nothing");
    put("apps/main/src/lib/a.ts", "export const a = 3;\n");
    const afterSilent = push("Ordinary edit");
    result = await gate(silentBase, afterSilent, usual);
    assert.ok(!result.ok, "a list that answers nothing must fail the gate");
    assert.match(result.text, /the risk-trigger check gave no answer/);
  } finally {
    server.close();
  }
  console.log("OK: risk triggers — one case per trigger, the diff reader, and the gate requiring the defect review.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
