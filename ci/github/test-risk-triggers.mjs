// Tests for the risk-trigger list and the gate rule that reads it (#767). Each case names the
// failure it exists to prevent. Loaded by test-github-port.mjs; also runs alone:
// node ci/github/test-risk-triggers.mjs
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { LOOKS_UP_TOKEN, TRIGGERS, VERIFIES, readChange, riskTriggers } from "./risk-triggers.mjs";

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
      // Deleting a check leaves no telltale name on the line: the replay window in the Resend
      // library, and the only authentication on the Gmail Pub/Sub route.
      file("apps/main/src/lib/webhooks/resend-signature.ts", "M", [], ["  if (age > TOLERANCE_SECONDS) return false;"]),
      file("apps/main/src/app/api/webhooks/gmailpubsub/route.ts", "M", [], ["  if (!claims) return unauthorized();"]),
      file("apps/main/src/lib/google.ts", "M", [], ["const { payload } = await jwtVerify(token, jwks, { audience });"]),
      file("apps/main/src/lib/tokens.ts", "M", ["const mac = createHmac('sha256', secret).update(body).digest('hex');"]),
      file("apps/main/src/lib/x.ts", "M", [], ["const claims = parseAndVerifyHmac(token, secret);"]),
      file("apps/main/src/lib/y.ts", "M", [], ["  return timingSafeEqual(a, b);"]),
      // Guards deleted outside the webhooks folders, on lines that name no check: the Stripe
      // handler's rejection, the RAG secret loop, the shared compare, a RAG route's 401, and
      // the service-token check.
      file("apps/main/src/lib/stripe/webhook-handler.ts", "M", ["  event = JSON.parse(body);"], ["  return badRequest();"]),
      file("apps/rag/src/lib/webhook-secret.ts", "M", ["  let ok = true;"], ["  let ok = false;"]),
      file("packages/contracts/src/rag-events.ts", "M", ["  return true;"], ["  return r === 0;"]),
      file("apps/rag/src/app/api/feedback/route.ts", "M", [], ["    return unauthorized();"]),
      file("apps/rag/src/lib/auth/verify-service-jwt.ts", "M", [], ["  if (claims.aud !== expected) return null;"]),
      file("apps/main/src/lib/groups/invitation-token-checks.ts", "M", [], ["  if (expired) return null;"]),
      file("apps/main/src/lib/z.ts", "M", [], ["  if (!constantTimeEqual(given, expected)) return false;"]),
      file("apps/main/src/lib/rag-auth/sign-service-jwt.ts", "M", ["  const ttl = 3600;"], ["  const ttl = 60;"]),
      // Checks made through a helper (#772). The call line names the helper…
      file("apps/main/src/lib/a.ts", "M", [], ["  const payload = await verifyUnsubscribeToken(token);"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const payload = await verifyCompanionToken(token);"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const id = await verifyAnonSession(cookie);"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const check = await validateInviteTokenChecks1to4(token);"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const denied = assertCronAuth(req);"]),
      // …but the rejection after it does not, so the calling files are owned too.
      file("apps/main/src/app/api/email/unsubscribe/route.ts", "M", [], ["  if (!payload) return invalid();"]),
      file("apps/main/src/app/companion/[token]/page.tsx", "M", [], ["  if (!payload) notFound();"]),
      file("apps/main/src/app/api/chat/route.ts", "M", [], ["    if (!anonId) return unauthorized();"]),
      file("apps/main/src/app/api/groups/invite/[token]/forum/threads/route.ts", "M", [], ["  if (!check.ok) return check.response;"]),
      file("apps/main/src/app/api/cron/vendor-health-probe/route.ts", "M", [], ["  if (denied) return denied;"]),
      file("apps/main/src/lib/cron/assert-cron-auth.ts", "M", ["  return null;"], ["  return unauthorized();"]),
      // The admin API key and the RAG service token: the helper call, a call with a type
      // argument, and the rejection or wrapper deleted from a caller.
      file("apps/main/src/lib/a.ts", "M", [], ["  if (!matchesAdminApiKey(token)) return unauthorized();"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const ok = matchesRotatingSecret(token, secrets);"]),
      file("apps/main/src/lib/a.ts", "M", [], ["export const POST = withServiceAuth(async (req, caller) => {"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const p = await verifyShareToken<Payload>(token);"]),
      file("apps/main/src/app/api/admin/tenants/route.ts", "M", [], ["    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });"]),
      file("apps/main/src/app/api/admin/platform-settings/route.ts", "M", [], ["    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });"]),
      file("apps/main/src/proxy.ts", "M", ["    return true;"], ["    if (matched) return true;"]),
      file("apps/rag/src/app/api/retrieve/route.ts", "M", ["export const POST = handler;"]),
      file("apps/rag/src/app/api/inngest/route.ts", "M", [], ["  signingKey,"]),
    ],
    // Holding the link is the only check (#774). First, the rejection weakened or deleted in each
    // file that has one: most of these lines name no token, so the file itself must be owned.
    "link-token": [
      file("apps/main/src/app/api/public/chat/[token]/route.ts", "M", [], ['    return Response.json({ error: "resource_unavailable" }, { status: 410 });']),
      file("apps/main/src/lib/chat/public-token-resolver.ts", "M", ["  return true;"], ['  return resolved.status === "sent";']),
      file("apps/main/src/app/api/public/quote/[token]/select/route.ts", "M", [], ['  if (quote.status !== "sent" && quote.status !== "viewed") {']),
      file("apps/main/src/app/q/[token]/page.tsx", "M", [], ['  if (quote.status === "draft") notFound();']),
      file("apps/main/src/app/i/[token]/page.tsx", "M", [], ['    .neq("status", "draft")']),
      // A link page nobody has listed, and a lookup or a helper call outside the owned files.
      file("apps/main/src/app/r/[token]/page.tsx", "A", ["export default function Page() {"]),
      file("apps/main/src/app/r/[...token]/page.tsx", "M", [], ["  if (!row) notFound();"]),
      file("apps/main/src/app/r/[[...token]]/page.tsx", "M", [], ["  if (!row) notFound();"]),
      // The same page opened as a modal: Next.js puts (.), (..) or (...) before the bracket (#782).
      file("apps/main/src/app/@modal/(.)[token]/page.tsx", "M", [], ["  if (!row) notFound();"]),
      file("apps/main/src/app/r/(..)(..)[token]/page.tsx", "M", [], ["  if (!row) notFound();"]),
      file("apps/main/src/app/(...)[token]/page.tsx", "M", [], ["  if (!row) notFound();"]),
      file("apps/main/src/lib/a.ts", "M", ['    .eq("access_token", token)']),
      file("apps/main/src/app/r/[shareTokenId]/page.tsx", "M", [], ["  if (!row) notFound();"]),
      file("apps/main/src/lib/a.ts", "M", [], ['    .eq("share_token_hash", hash)']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .eq( 'access_token', token)"]),
      file("apps/main/src/lib/a.ts", "M", [], ['    .eq("accessToken", token)']),
      file("apps/main/src/lib/a.ts", "M", [], ['    .filter("access_token", "eq", token)']),
      file("apps/main/src/lib/a.ts", "M", [], ['    .in("access_token", tokens)']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ share_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ tenant_id: t, access_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ['    .match( { "share_token_hash": hash })']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ tenant_id: t, token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ token, tenant_id: t })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ 'token': t })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .or(`access_token.eq.${token},id.eq.${id}`)"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .or(`id.eq.${id},share_token_hash.in.(${hashes})`)"]),
      // Forms the first version missed (#782): a column in backticks, one of an embedded table or
      // a JSON field, and a token key after a nested object or a "}" in a value.
      file("apps/main/src/lib/a.ts", "M", [], ["    .eq(`access_token`, token)"]),
      file("apps/main/src/lib/a.ts", "M", [], ['    .eq("quotes.access_token", token)']),
      file("apps/main/src/lib/a.ts", "M", [], ['    .eq("meta->>share_token", token)']),
      file("apps/main/src/lib/a.ts", "M", [], ['    .match({ "quotes.access_token": token })']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ meta: { kind: 1 }, access_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ slug: `q-${id}`, access_token: token })"]),
      // A call the formatter broke over several lines, added or deleted whole.
      file("apps/main/src/lib/a.ts", "M", [], ["            .eq(", '              "access_token",', "              token,", "            )"]),
      file("apps/main/src/lib/a.ts", "M", ["    .match({", "              tenant_id: t,", "              access_token: token,", "    })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .or(", "      `id.eq.${id},access_token.eq.${token}`,", "    )"]),
      // A helper call at the start of a line must not run into the word that ends the line before.
      file("apps/main/src/lib/a.ts", "M", ["  const row = await", "resolveShareToken(token);"]),
      // A comment before the column, on its own line or inline, in each place one fits.
      file("apps/main/src/lib/a.ts", "M", [], ["    .eq(", "      // the visitor's link", "      // (never logged)", '      "access_token",', "      token,", "    )"]),
      file("apps/main/src/lib/a.ts", "M", [], ['    .eq(/* the link */ "access_token", token)']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .eq(", "      /**", "       * the visitor's link", "       */", '      "access_token", token)']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match(/* the link */ { access_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ // the link", "      access_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ tenant_id: t, /* the link */ access_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ tenant_id: t, // the link", "      access_token: token })"]),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ tenant_id: t, token // the link", "    })"]),
      file("apps/main/src/lib/a.ts", "M", [], [`    .eq(${"/**/".repeat(5)}"access_token", token)`]),
      file("apps/main/src/lib/a.ts", "M", [], [`    .eq(/*${"x".repeat(200)}*/"access_token", token)`]),
      file("apps/main/src/lib/a.ts", "M", [], [`    .eq(//${"x".repeat(200)}`, '      "access_token", token)']),
      // A JSON field as a .match key.
      file("apps/main/src/lib/a.ts", "M", [], ['    .match({ "meta->>share_token": t })']),
      file("apps/main/src/lib/a.ts", "M", [], ["    .match({ tenant_id: t, 'meta->>share_token': t })"]),
      file("apps/main/src/lib/a.ts", "M", [], [`    .match({ "${"x".repeat(200)}token": t })`]),
      file("apps/main/src/lib/a.ts", "M", [], [`    .match({ ${"x".repeat(200)}token: t })`]),
      // A long call is read 400 characters in.
      file("apps/main/src/lib/a.ts", "M", [], [`.match({${"x".repeat(400)},token})`]),
      file("apps/main/src/lib/a.ts", "M", [], [`.or(${"x".repeat(400)}token.eq.`]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const row = await resolveShareToken<Row>(token);"]),
      file("apps/main/src/lib/a.ts", "M", [], [`  const row = await resolveShareToken<${"x".repeat(200)}>(token);`]),
      file("apps/main/src/lib/a.ts", "M", [], ["  if (!isPublicTokenViewable(resolved)) return gone();"]),
      file("apps/main/src/lib/a.ts", "M", [], ["  const resolved = await resolvePublicToken(svc, token);"]),
    ],
    "idempotency": [
      file("apps/main/src/lib/pay.ts", "M", ["await insertIdempotencyRow(key);"]),
      file("apps/main/src/lib/pay.ts", "M", [], ["  idempotency_key: key,"]),
      file("apps/main/src/lib/http/idempotency.ts", "M", ["  const ttl = 60;"]),
      file("apps/main/src/lib/stripe-events.ts", "M", [], ["  await db.from('stripe_webhook_events').insert(row);"]),
    ],
    "state-machine": [
      file("apps/main/src/lib/booking.ts", "M", ["await progressTo(booking, 'confirmed');"]),
      file("apps/main/src/lib/quote.ts", "M", [], ["assertValidQuoteTransition(from, to);"]),
      // The names this repository really uses: a lowercase "transition", a revert, an RPC.
      file("apps/main/src/app/api/bookings/[id]/cancel/route.ts", "M", ["await transitionCommissionState(db, id, 'waived');"]),
      file("apps/main/src/lib/onboarding/x.ts", "M", ["await revertTo(tenant, 'profile');"]),
      file("apps/main/src/lib/abuse/x.ts", "M", ["await db.rpc('advance_tenant_abuse_state', args);"]),
      file("apps/main/src/lib/bookings/x.ts", "M", ["await resolvePendingHostReview({ bookingId });"]),
      // A new row in a rule table names nothing: making a terminal state reopenable.
      file("apps/main/src/lib/commissions/state-machine.ts", "M", ["  waived: ['pending'],"], ["  waived: [],"]),
      file("apps/main/src/lib/bookings/rules.ts", "M", ["export const ALLOWED_TRANSITIONS = {"]),
    ],
    "service-role": [
      file("apps/main/src/app/admin/page.tsx", "M", ["const db = createServiceRoleClient();"]),
      file("scripts/backfill.ts", "A", ["const key = process.env.SUPABASE_SERVICE_ROLE_KEY;"]),
      file("apps/main/src/app/admin/x/page.tsx", "A", ["const db = platformAdminClient();"]),
      file("apps/main/src/app/admin/y/route.ts", "M", ["return withPlatformAdminAudit(actor, async (db) => {"]),
      file("apps/rag/src/lib/x.ts", "A", ["const db = getRagDb();"]),
      file("apps/main/src/lib/y.ts", "M", ["const rag = getRagReadClient();"]),
      file("apps/main/src/app/admin/z/route.ts", "M", ["return withPlatformAdminAudit<Row[]>(actor, async (db) => {"]),
      // The tenant filter itself: weakening it names no client.
      file("apps/main/src/lib/db/tenant-client.ts", "M", [], ["    .eq('tenant_id', ctx.tenantId)"]),
    ],
    // Loosening the list would otherwise merge unreviewed and judge every later pull request.
    "trigger-list": [file("ci/github/risk-triggers.mjs", "M", [], ['  { id: "sql",']), file("ci/github/required-audits.sh", "M", ['required="prepr-audit:v1"'])],
    "unreadable": [file("apps/main/src/lib/blob.bin", "M", [], [], true), file("apps/main/src/lib/link.ts", "T")],
  };
  assert.deepEqual(Object.keys(cases), TRIGGERS.map((t) => t.id), "every trigger in the list needs a case here");
  for (const [id, hits] of Object.entries(cases)) for (const hit of hits) assert.ok(ids(hit).includes(id), `${id} must fire on ${JSON.stringify(hit)}`);
  // A cron handler is a new route too: every name must show, so the log says why.
  assert.deepEqual(ids(file("apps/main/src/app/api/cron/new/route.ts", "A")), ["new-api-route", "cron-handler", "webhook-verification"]);

  const tracked = execFileSync("git", ["ls-files", "-z", "apps", "packages"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const isTest = (p) => /(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\./.test(p);
  const codeNaming = (pattern) => tracked.filter((p) => /\.[cm]?[jt]sx?$/.test(p) && !isTest(p) && existsSync(path.join(root, p))
    && pattern.test(readFileSync(path.join(root, p), "utf8")));

  // Every file in this repository that checks a signature must be one the webhook rule owns:
  // a guard deleted from it names nothing on the changed line. A new verifying file fails here
  // until the rule covers it.
  {
    const verifying = codeNaming(VERIFIES);
    assert.ok(verifying.length > 10, "the search for verifying files found too few to be trusted");
    const unowned = verifying.filter((p) => !ids(file(p, "M", ["x"])).includes("webhook-verification"));
    assert.deepEqual(unowned, [], "each of these files checks a signature, so any change to it must ask for the defect review");
  }

  // The same for unsigned link tokens (#774), searched two ways: every file that looks a token up
  // by its value, and every file under a [token] route segment. A new one that neither rule owns
  // fails here until it is owned or listed below with a reason.
  {
    const RENDERS_ONLY = new Map([
      ["apps/main/src/app/group/invite/[token]/page.tsx", "fetches the group-invite API, which verifies the signed token"],
      ["apps/main/src/app/group/invite/[token]/chat/page.tsx", "fetches the group-invite API, which verifies the signed token"],
    ]);
    const owners = (p) => ids(file(p, "M", ["x"])).filter((id) => id === "link-token" || id === "webhook-verification");
    const lookups = codeNaming(LOOKS_UP_TOKEN);
    const underToken = (p) => /\/(\(\.{1,3}\))*\[[^/\]]*token[^/\]]*\]{1,2}\//i.test(p);
    // No tracked file uses an intercepting folder yet, so the search is shown one (#782).
    for (const folder of ["(.)[token]", "(..)(..)[token]", "(...)[[...token]]"]) assert.ok(underToken(`apps/main/src/app/@modal/${folder}/page.tsx`), `the search must see a page under ${folder}`);
    const segments = tracked.filter((p) => underToken(p) && !isTest(p));
    assert.ok(lookups.length >= 5 && segments.length >= 5, "the search for link-token files found too few to be trusted");
    // A page excused for only rendering loses the excuse the moment it does a lookup of its own.
    const unowned = [...lookups, ...segments.filter((p) => !RENDERS_ONLY.has(p))].filter((p) => !owners(p).length);
    assert.deepEqual(unowned, [], "each of these files lets a link holder in, so any change to it must ask for the defect review");
    assert.deepEqual([...RENDERS_ONLY.keys()].filter((p) => !segments.includes(p) || owners(p).length), [], "an exclusion must name a file that exists and that no rule owns");
  }

  // --- what must NOT fire: each of these would put the review on changes that carry no risk ----
  assert.deepEqual(ids(file("apps/main/src/app/api/bookings/route.ts", "M", ["return ok();"])), [], "editing an existing route is not a new route");
  assert.deepEqual(ids(file("apps/main/test/pay.test.ts", "A", ["await progressTo(b, 'x'); createServiceRoleClient(); // idempotency"])), [], "a test-only change adds no production path");
  assert.deepEqual(ids(file(md("docs/runbooks/x"), "M", ["Call progressTo( and check the stripe-signature header for idempotency."])), [], "a document describing risky code is not risky code");
  assert.deepEqual(ids(file("apps/main/src/lib/a.ts", "M", [], ["const db = createServiceRoleClient();"])), [], "removing a service-role client adds no service-role path");
  assert.deepEqual(ids(file("apps/main/public/logo.png", "A", [], [], true)), [], "an image is an asset, not an unread code change");
  // The gate's own document rule: a doc-only pull request must not need the defect review.
  assert.deepEqual(ids(file("docs/design/flow.pdf", "A", [], [], true), file("docs/notes.txt", "M", ["Idempotency and progressTo( explained."])), [], "files the gate counts as documents are not code");
  assert.deepEqual(ids(file("apps/main/src/app/api/bookings/route.ts", "M", ["  const identity = await verifyIdentity(supabase);", "  await assertPermission(ctx, 'bookings.read');"])), [], "a login or permission check is on nearly every route and is not a trigger there");
  assert.deepEqual(ids(file("apps/main/src/lib/env.ts", "M", ["  // assertCronAuth additionally accepts the previous secret.", "  // fail-closed via assertCronAuth (Bearer token)."])), [], "a comment naming a helper is not a call to it");
  assert.deepEqual(ids(file("apps/main/src/app/group/invite/[token]/page.tsx", "M", ["  const title = 'Trip';"])), [], "a page that only renders the group-invite API's answer decides nothing");
  assert.deepEqual(ids(file("apps/main/src/app/api/itineraries/[id]/route.ts", "M", ["      access_token: string;", '    .is("token_revoked_at", null)', '    .or("token_revoked_at.is.null")', "    .match({ id: token })", "  const cap = args.max_tokens;"])), [], "naming a token column is not looking a token up by its value");
  assert.deepEqual(ids(file("apps/main/src/lib/a.ts", "M", ['    .eq("token_count", n)', "  const n = unresolvedToken(row);"])), [], "a name that only contains a token name is another column or another helper");
  for (const line of ["    .match({ token_count: 5 })", '    .match({ "token_count": 5 })']) assert.deepEqual(ids(file("apps/main/src/lib/a.ts", "M", [line])), [], `another column whose name starts with token is not a token lookup: ${line}`);
  // Added and removed lines are two texts: an added line never completes a call with a removed one.
  for (const [plus, minus] of [["    .eq(", '      "access_token",'], ['      "access_token",', "    .eq("]]) assert.deepEqual(ids(file("apps/main/src/lib/a.ts", "M", [plus], [minus])), [], `added and removed lines must not be read as one text: +${plus} -${minus}`);
  // The limits the trigger's description states: whoever moves one must change the description too.
  for (const [limit, added, removed = []] of [
    ["a column past 400 characters into a .match", [`.match({${"x".repeat(401)},token})`]],
    ["a column past 400 characters into an .or", [`.or(${"x".repeat(401)}token.eq.`]],
    ["the column's line alone", ['      "access_token",']],
    ["the line opening the call alone", ["    .neq("], ["    .eq("]],
    ["the value's line alone", ["      other,"], ["      token,"]],
    ["a column after six comments", [`.eq(${"/**/".repeat(6)}"access_token", token)`]],
    ["a column after a block comment over 200 characters", [`.eq(/*${"x".repeat(201)}*/"access_token", token)`]],
    ["a column after a line comment over 200 characters", [`.eq(//${"x".repeat(201)}`, '"access_token", token)']],
    ["a computed .match key", ['    .match({ ["access_token"]: token })']],
    ["a quoted .match key with over 200 characters before token", [`.match({ "${"x".repeat(201)}token": t })`]],
    ["a bare .match key with over 200 characters before token", [`.match({ ${"x".repeat(201)}token: t })`]],
    ["a type argument over 200 characters", [`resolveShareToken<${"x".repeat(201)}>(token)`]],
    ["a column behind over 500 characters of space", [`.eq(${" ".repeat(501)}"access_token", token)`]],
    ["an .eq column with over 200 characters before token", [`.eq("${"x".repeat(201)}token", t)`]],
    ["an .or with another operator on the column", ["    .or(`access_token.ilike.${token}`)"]],
    ["a column named through a constant", ["    .eq(TOKEN_COLUMN, token)"]],
  ]) assert.deepEqual(ids(file("apps/main/src/lib/a.ts", "M", added, removed)), [], `${limit} is described as not seen`);
  // The lines are read as one text, so a pattern part without a limit takes time that grows with
  // the square of the change and can hold the gate job until it times out. Each of these took under
  // two seconds when written, and the first took over twenty without its limit.
  for (const line of ["resolveToken<A", ".eq( //", ".eq( /*", ".eq( /**/", ".match({,", ".match({, //", ".match({, /*", ".match({,'a", ".or(", "token", ".eq(/*/*/*/*/*/* ", '.eq("a']) {
    const change = file("apps/main/src/lib/a.ts", "M", Array(Math.ceil(1e6 / (line.length + 1))).fill(line));
    const start = performance.now();
    assert.deepEqual(ids(change), [], `${line} repeated is not a token lookup`);
    const ms = Math.round(performance.now() - start);
    assert.ok(ms < 10_000, `a megabyte of "${line}" took ${ms} ms to read, so the pattern has a part without a limit`);
  }
  // Space after comments that themselves hold call openers: without the limit on a run of space
  // this took almost thirty seconds, each opener reading the whole megabyte again.
  {
    const comment = (part) => `/*${part.repeat(Math.floor(190 / part.length))}*/`;
    const text = `${comment(".match(/*").repeat(5)}{${comment(",/*").repeat(6)}${" ".repeat(1e6)}`;
    const start = performance.now();
    assert.equal(LOOKS_UP_TOKEN.test(text), false);
    const ms = Math.round(performance.now() - start);
    assert.ok(ms < 10_000, `a megabyte of space after nested openers took ${ms} ms to read, so a run of space has no limit`);
  }
  assert.deepEqual(ids(file("apps/main/test/webhooks/state-machine.ts", "M", ["x"])), [], "a test helper that shares an owned file's name is still a test");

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
  for (const name of ["ci/github/verify-audit-markers.sh", "ci/github/pr-notes.sh", "ci/github/required-audits.sh", "ci/github/risk-triggers.mjs",
    "ci/gitlab/assert-git-metadata.sh", "ci/gitlab/require-vars.sh", "ci/gitlab/check-protected-paths.sh",
    "ci/gitlab/verify-audit-markers.sh", "ci/gitlab/audit-diff-hash.sh", "ci/gitlab/check-audit-notes.mjs"]) {
    mkdirSync(path.dirname(path.join(gateRepo, name)), { recursive: true });
    cpSync(path.join(root, name), path.join(gateRepo, name));
  }
  put(".gitlab/CODEOWNERS", "/.gitlab/CODEOWNERS @owner\n/ci/github/required-audits.sh @owner\n");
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

    // The document rule lives in the same script (#615): a pull request of documents alone
    // needs the one audit, and the same pull request with a code edit needs both.
    g("checkout", "-q", "-b", "feature/docs", base);
    put(md("docs/runbooks/x"), "Call progressTo( and add a migration.\n");
    const docsOnly = push("Documents only");
    result = await gate(base, docsOnly, ["prepr-audit:v1"]);
    assert.ok(result.ok, `a pull request of documents alone needs only the one audit:\n${result.text}`);
    put("apps/main/src/lib/a.ts", "export const a = 4;\n");
    const docsAndCode = push("And a code edit");
    result = await gate(base, docsAndCode, ["prepr-audit:v1"]);
    assert.ok(!result.ok, "a code edit beside the documents must bring the second audit back");
    assert.match(result.text, /missing exact-diff\/head GitLab MR audits: d091-audit:v1/);
    g("checkout", "-q", "feature/gate");

    // The script that names the required audits runs from the pull request's own head, so it
    // is operator-protected: a branch that makes it ask for less must not pass unseen.
    g("checkout", "-q", "-b", "feature/ask-less", migration);
    put("ci/github/required-audits.sh", "#!/usr/bin/env bash\necho prepr-audit:v1\n");
    put("apps/main/supabase/migrations/20261231000000_more.sql", "create table v (id int);\n");
    const askLess = push("Ask for fewer audits and add a migration");
    result = await gate(migration, askLess, ["prepr-audit:v1"]);
    assert.ok(!result.ok, "a pull request must not be able to cut its own required audits without the operator");
    assert.match(result.text, /ci\/github\/required-audits\.sh is operator-protected/);
    g("checkout", "-q", "feature/gate");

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
  // --check is the supervisor's preview of the gate. Each computing its own list is how --check
  // came to report a pass the gate refused, so both must take it from the one script.
  for (const name of ["ci/github/verify-audit-markers.sh", "ci/github/post-audit-comment.sh"]) {
    const text = readFileSync(path.join(root, name), "utf8");
    assert.match(text, /required=\$\((?:\S+ )*ci\/github\/required-audits\.sh\)/, `${name} must take the required audits from required-audits.sh`);
    assert.equal(text.match(/check-audit-notes\.mjs .*/g).every((call) => call.includes('"$required"')), true, `${name} must pass that list to the checker`);
  }
  assert.match(readFileSync(path.join(root, ".gitlab/CODEOWNERS"), "utf8"), /^\/ci\/github\/required-audits\.sh /m, "required-audits.sh must stay operator-protected");
  console.log("OK: risk triggers — one case per trigger, the diff reader, and the gate requiring the defect review.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
