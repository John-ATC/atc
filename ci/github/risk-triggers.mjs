#!/usr/bin/env node
// Which risk triggers a change hits (#767). `audit_marker_gate` requires the defect review on
// every pull request that hits one, so a risky change nobody launched `defect-reviewer` on can
// no longer pass. TRIGGERS below is the one list: the runbook points here instead of repeating it.
//
// Usage: node ci/github/risk-triggers.mjs BASE_SHA HEAD_SHA    one line per trigger hit, then
//                                                              "risk-triggers: hit" or ": none"
//        node ci/github/risk-triggers.mjs --list               the list, as the runbook cites it
//
// The gate reads the last line and fails on anything else, so a copy that printed nothing can
// never read as "no trigger". It runs the BASE revision's copy from a temporary directory, so
// this file imports nothing but Node's own modules.
//
// It errs towards asking for the review: a text match is not proof of a risky change, and a
// change it cannot read counts as a trigger. The cost of a false hit is one review; the cost of
// a miss is the gap this file exists to close.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Tests and documents describe risky code without being it; a test-only change adds no
// production path. Everything else is read, the CI scripts and this file included.
const isTest = (p) => /(^|\/)(tests?|__tests__|e2e)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
// Under docs/ and specs/ this is the gate's own document rule (ci/gitlab/verify-audit-markers.sh).
const isDocument = (p) => /\.mdx?$/i.test(p)
  || (/^(docs|specs)\//.test(p) && /\.(txt|rst|adoc|html?|css|pdf|png|jpe?g|gif|svg|webp|ico|diff|patch|csv)$/i.test(p));
const readsAsCode = (f) => !isTest(f.path) && !isDocument(f.path);
// A binary diff of one of these is an asset, not an unread code change.
const isAsset = (p) => /\.(png|jpe?g|gif|webp|ico|woff2?)$/i.test(p);

const added = (pattern) => (f) => readsAsCode(f) && f.added.some((line) => pattern.test(line));
const touched = (pattern) => (f) => readsAsCode(f) && [...f.added, ...f.removed].some((line) => pattern.test(line));
// The added lines as one text and the removed lines as another, for a call written over several lines.
const touchedText = (pattern) => (f) => readsAsCode(f) && [f.added, f.removed].some((lines) => pattern.test(lines.join("\n")));
// Files that own a risk: any change to one counts, because a rule table or a deleted check
// carries no telltale name on the changed line.
const owned = (pattern) => (f) => readsAsCode(f) && pattern.test(f.path);
const apiRoute = /^apps\/[^/]+\/src\/app\/api\/(.+\/)?route\.[cm]?[jt]sx?$/;

// A line that checks a signature, a signed token or a shared secret, directly or through one of
// this repository's helpers (verify…Token, verify…Session, validateInviteToken…, assertCronAuth,
// matches…Secret, matches…ApiKey, withServiceAuth). The helper names count only as a call (the
// name, then its bracket), so a comment that mentions one does not make its file a verifying
// file. Two things are left out on purpose. A user's login or permission check (verifyIdentity,
// assertPermission): nearly every route calls one, and the code that performs it sits in the
// auth libraries the rule owns. An unsigned link token looked up in the database: nothing is
// verified, the row is the check, and the link-token rule below owns those files.
// The test reads every code file under apps/ and packages/ with this same pattern and fails
// unless the file is one the webhook rule owns, so a new file that uses one of these names
// cannot stay outside the rule. A helper under a new name is seen only once it is listed here.
export const VERIFIES = /constructEvent|verify\w*(Signature|Jwt)|(verify\w*(Token|Session)|validateInviteToken\w*|assertCronAuth|matches\w*(Secret|ApiKey)|withServiceAuth)(<[^()]*>)?\(|jwtVerify|createHmac|parseAndVerifyHmac|timingSafe\w*|constantTimeEqual|[\w-]+-signature\b/i;
// Folders where every route checks a token or a secret before it does anything: the cron
// handlers (assertCronAuth) and the group-invite routes (the invitation token).
const VERIFYING_FOLDERS = /^apps\/[^/]+\/src\/app\/api\/(cron|groups\/invite)\//;
// Every route of the RAG app sits behind the signed service token (withServiceAuth) or a
// signature of its own.
const RAG_API = /^apps\/rag\/src\/app\/api\//;
// Files that verify and sit outside those folders and the webhook and auth folders. A deleted
// guard in one of them ("if (!validSignature) return …") names nothing on the changed line.
const VERIFYING_FILES = new Set([
  "apps/main/src/app/api/admin/platform-settings/route.ts",
  "apps/main/src/app/api/admin/tenants/route.ts",
  "apps/main/src/app/api/chat/route.ts",
  "apps/main/src/app/api/email/unsubscribe/route.ts",
  "apps/main/src/app/companion/[token]/page.tsx",
  "apps/main/src/inngest/rag-sync-deliver.ts",
  "apps/main/src/lib/chat/anon-session-cookie.ts",
  "apps/main/src/lib/cron/assert-cron-auth.ts",
  "apps/main/src/lib/email/send.ts",
  "apps/main/src/lib/email/unsubscribe-token.ts",
  "apps/main/src/lib/groups/invitation-token-checks.ts",
  "apps/main/src/lib/groups/invitation-token.ts",
  "apps/main/src/lib/rag-sync/publish-chunk-feedback.ts",
  "apps/main/src/proxy.ts",
  "apps/rag/src/app/api/feedback/route.ts",
  "apps/rag/src/app/api/platform-settings-events/route.ts",
  "apps/rag/src/app/api/tenant-events/route.ts",
  "apps/rag/src/lib/redis/client.ts",
  "packages/contracts/src/rag-events.ts",
]);

// Code that looks a token up in the database by its value, or calls one of the helpers that do
// it for the public chat (resolvePublicToken, isPublicTokenViewable). The row found is the whole
// check: whoever holds the link is let in (#774). It is matched against several lines at once,
// because a long call puts its column on a line of its own (#782). The test reads every code file
// with this pattern and fails unless the link-token or the webhook rule owns the file. Each part
// that could run on over such a long text has a limit, so the time stays in step with its length.
// GAP is what may stand before a column, or after a .match key: space (up to 500 characters at a
// time), and up to five comments.
const GAP = /\s{0,500}((\/\/[^\n]{0,200}\n|\/\*([^*]|\*(?!\/)){0,200}\*\/)\s{0,500}){0,5}/.source;
export const LOOKS_UP_TOKEN = new RegExp([
  /\.(eq|filter|in)\(GAP["'`][^"'`]{0,200}token(_hash)?["'`]/, // .eq("access_token", token), .eq("quotes.access_token", token)
  /\.match\(GAP\{(.{0,400},)?GAP(["'][^"'`]{0,200}|[\w.]{0,200})token(_hash)?["']?GAP[,:}]/, // .match({ tenant_id: t, access_token: token })
  /\.or\(.{0,400}token(_hash)?\.(eq|in)\./, // .or(`access_token.eq.${token},…`)
  /\b(resolve\w*Token|is\w*TokenViewable)(<[^()]{0,200}>)?\(/,
].map((r) => r.source.replaceAll("GAP", GAP)).join("|"), "is");
// Everything under a [token] route segment, catch-all and intercepting forms ((.)[token])
// included, so a new link page or route is owned from its first commit, and the resolver the
// public chat route calls.
const LINK_TOKEN_FILES = /^apps\/[^/]+\/src\/app\/(.+\/)?(\(\.{1,3}\))*\[[^/\]]*token[^/\]]*\]{1,2}\/|\/public-token-resolver\.ts$/i;
// The [token] files whose token is signed. The companion page and the group-invite API verify it
// and belong to the webhook rule; the two group-invite pages only render what that API answers.
const SIGNED_TOKEN_FILES = /^apps\/main\/src\/app\/(api\/groups\/invite\/|(companion\/\[token\]|group\/invite\/\[token\](\/chat)?)\/page\.tsx$)/;

// `what` is the wording the runbook cites. `hits` takes one changed file:
// { path, status: "A" | "M" | "D" | other, binary, added: string[], removed: string[] }.
export const TRIGGERS = [
  { id: "sql",
    what: "A SQL file is added, changed or deleted: a migration, a schema snapshot, a backfill or a fix-up script.",
    hits: (f) => /\.sql$/i.test(f.path) },
  { id: "new-api-route",
    what: "A route file is added under apps/*/src/app/api/. A moved or renamed route counts as added.",
    hits: (f) => f.status === "A" && apiRoute.test(f.path) },
  { id: "inngest-function",
    what: "A file is added under apps/*/src/inngest/, or a line calling createFunction( is added.",
    hits: (f) => (f.status === "A" && /^apps\/[^/]+\/src\/inngest\//.test(f.path) && readsAsCode(f)) || added(/createFunction\s*\(/)(f) },
  { id: "cron-handler",
    what: "A file is added under apps/*/src/app/api/cron/, or a schedule line is added to a vercel.json.",
    hits: (f) => (f.status === "A" && /^apps\/[^/]+\/src\/app\/api\/cron\//.test(f.path) && readsAsCode(f))
      || (/(^|\/)vercel\.json$/.test(f.path) && f.added.some((line) => /"schedule"/.test(line))) },
  { id: "webhook-verification",
    what: "Any change to a file that checks a signature, a signed token or a shared secret, whether directly or through a helper: a file with webhook in its path, the auth libraries (apps/*/src/lib/auth/, apps/*/src/lib/rag-auth/), the cron handlers (apps/*/src/app/api/cron/), the group-invite routes (apps/*/src/app/api/groups/invite/), every route of the RAG app (apps/rag/src/app/api/), or a file listed in VERIFYING_FILES. Also a line, anywhere, that names such a check and is added or removed: constructEvent, a verify…Signature, verify…Jwt, verify…Token or verify…Session call, validateInviteToken…, assertCronAuth, matches…Secret, matches…ApiKey, withServiceAuth, jwtVerify, createHmac, parseAndVerifyHmac, timingSafe…, constantTimeEqual, or a …-signature header name. Two checks are not triggers outside the auth libraries: a user's login or permission check (verifyIdentity, assertPermission), which nearly every route calls, and an unsigned link token looked up in the database, which is the link-token trigger. A helper under a name not listed here is not seen.",
    hits: (f) => owned(/webhook/i)(f) || owned(/^apps\/[^/]+\/src\/lib\/(auth|rag-auth)\//)(f) || owned(VERIFYING_FOLDERS)(f) || owned(RAG_API)(f)
      || (readsAsCode(f) && VERIFYING_FILES.has(f.path)) || touched(VERIFIES)(f) },
  { id: "link-token",
    what: "Any change to a file that grants access on an unsigned link token, where holding the link is the whole check: every file under a [token], [...token] or [[...token]] route segment in apps/*/src/app/, an intercepting one such as (.)[token] included (the public chat and quote-select routes, the /q and /i pages, and any new one), and public-token-resolver.ts. Also code, anywhere, that looks a token up in the database by its value (.eq, .filter, .in or .match on a …token or …token_hash column, or an .or holding an eq or in filter on one, a JSON field or an embedded table's column included, on one line or several, with or without comments before the column) or calls resolve…Token or is…TokenViewable, and is added or removed. Only the changed lines are read, so outside the owned files a change to part of a call written over several lines is not seen unless it changes both the line opening the call and the column's line: turning only .eq( into .neq(, or changing only the value, is missed. Other forms known not to be seen there: a column more than 400 characters into a .match or .or, one behind more than 500 characters of space, an .eq, .filter or .in column with more than 200 characters before the word token, an .or with another operator on the column (access_token.ilike.x), an .eq, .filter or .in column or a .match key next to more than five comments or one longer than 200 characters, a computed .match key (['access_token']: token), a .match key with more than 200 characters before the word token, a helper call whose type argument is longer than 200 characters, and a column with another kind of name or named through a constant. The [token] files whose token is signed are not included: the companion page and the group-invite API belong to webhook-verification, and the two group-invite pages only render that API's answer.",
    hits: (f) => (owned(LINK_TOKEN_FILES)(f) && !SIGNED_TOKEN_FILES.test(f.path)) || touchedText(LOOKS_UP_TOKEN)(f) },
  { id: "idempotency",
    what: "Any change to an idempotency.ts file, or a line naming idempotency (a key, a row, a column) or the stripe_webhook_events dedup table is added or removed.",
    hits: (f) => owned(/(^|\/)idempotency\.ts$/)(f) || touched(/idempoten|stripe_webhook_events/i)(f) },
  { id: "state-machine",
    what: "Any change to a state-machine.ts file, or a line is added or removed that calls a state transition (progressTo, transitionTo, revertTo, resolvePendingHostReview, or any call whose name contains transition in either case) or names ALLOWED_TRANSITIONS or an advance_tenant_…_state function.",
    hits: (f) => owned(/(^|\/)state-machine\.ts$/)(f)
      || touched(/\b(progressTo|revertTo|resolvePendingHostReview|\w*transition\w*)\s*\(|ALLOWED_TRANSITIONS|advance_tenant_\w+_state/i)(f) },
  { id: "service-role",
    what: "Any change to a file under apps/*/src/lib/db/, where the clients that bypass row-level security and the tenant filter are defined, or a line is added that makes such a client or reads its key: a …ServiceRoleClient call, platformAdminClient, withPlatformAdminAudit, getRagDb, getRagReadClient, or SERVICE_ROLE_KEY. tenantClient( is not listed: it applies the tenant filter and most data access goes through it, so naming it would ask for the review on most pull requests.",
    hits: (f) => owned(/^apps\/[^/]+\/src\/lib\/db\//)(f)
      || added(/\b(\w*ServiceRoleClient|platformAdminClient|withPlatformAdminAudit|getRagDb|getRagReadClient)\s*(<[^()]*>)?\s*\(|SERVICE_ROLE_KEY/)(f) },
  { id: "trigger-list",
    what: "Any change to this list (ci/github/risk-triggers.mjs) or to the script that turns its answer into the required audits (ci/github/required-audits.sh). The base copy of the list judges a pull request, so a loosened list would otherwise take effect, unreviewed, for every later one.",
    hits: (f) => f.path === "ci/github/risk-triggers.mjs" || f.path === "ci/github/required-audits.sh" },
  { id: "unreadable",
    what: "A change this script cannot read counts as a trigger: a binary file that is not a known image or font, a change that is neither an add, an edit nor a delete, or a diff that could not be read at all.",
    hits: (f) => !["A", "M", "D"].includes(f.status) || (f.binary && !isAsset(f.path) && !isDocument(f.path)) },
];

/** @returns {{id: string, paths: string[]}[]} the triggers hit, each with the files that hit it */
export function riskTriggers(files) {
  return TRIGGERS.map(({ id, hits }) => ({ id, paths: files.filter(hits).map((f) => f.path) })).filter((t) => t.paths.length);
}

/** The changed files of base...head (the range the audit markers are bound to), with their lines. */
export function readChange(base, head, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", ["-c", "core.quotePath=false", "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", ...args, `${base}...${head}`],
    { cwd, encoding: "utf8", maxBuffer: 1024 ** 3 });
  const fields = git("--name-status", "-z").split("\0").slice(0, -1);
  const files = [];
  for (let i = 0; i < fields.length; i += 2) files.push({ status: fields[i], path: fields[i + 1], binary: false, added: [], removed: [] });
  if (!files.length) throw new Error("empty diff");
  // Headers come in the same order as the name list, so the list (which -z gives exactly) names
  // each file and a path with a space or a quote never has to be parsed out of a header.
  let index = -1, inHunk = false;
  for (const line of git("--unified=0").split("\n")) {
    if (line.startsWith("diff --git ")) { index += 1; inHunk = false; }
    else if (index < 0) throw new Error("diff text before the first file header");
    else if (line.startsWith("@@")) inHunk = true;
    // Before the first hunk, "+++ " and "--- " are the file header. Inside one they are content:
    // a removed SQL comment reads "--- …".
    else if (!inHunk) { if (/^(Binary files .* differ|GIT binary patch)$/.test(line)) files[index].binary = true; }
    else if (line.startsWith("+")) files[index].added.push(line.slice(1));
    else if (line.startsWith("-")) files[index].removed.push(line.slice(1));
  }
  if (index + 1 !== files.length) throw new Error(`diff has ${index + 1} file headers for ${files.length} changed paths`);
  return files;
}

function main(args) {
  if (args.length === 1 && args[0] === "--list") {
    for (const { id, what } of TRIGGERS) console.log(`${id}: ${what}`);
    return;
  }
  const [base, head] = args;
  if (args.length !== 2 || !/^[0-9a-f]{40}$/.test(base) || !/^[0-9a-f]{40}$/.test(head)) {
    console.error("Usage: risk-triggers.mjs BASE_SHA HEAD_SHA | --list");
    process.exit(2);
  }
  let hit;
  try {
    hit = riskTriggers(readChange(base, head));
  } catch (error) {
    console.error(`risk-triggers: could not read the change, so it counts as a trigger: ${error.message}`);
    hit = [{ id: "unreadable", paths: ["(the whole diff)"] }];
  }
  for (const { id, paths } of hit) console.log(`${id}: ${paths[0]}${paths.length > 1 ? ` (+${paths.length - 1} more)` : ""}`);
  console.log(`risk-triggers: ${hit.length ? "hit" : "none"}`);
}

// The gate runs a copy under a temporary directory, which can sit behind a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
