# #614 — Production schema ahead of the production build, 2026-07-29 to 2026-11-17: audit

Retrospective and read-only. The window closed on 2026-11-17, when `dev` was released to production (D-406). Nothing here queried or changed a production system. Every finding is derived from the repository; the few facts about production come from the records cited beside them.

## Result

- **The July build never read or wrote `email_log` or `email_suppressions` as `authenticated` or `anon`.** D-383's revoke broke nothing in production. Section 1 lists the paths checked.
- **Nineteen migrations ran ahead of the July build**, 17 on the main database and 2 on the RAG database. **All nineteen were compatible with it.** Sixteen only added or changed things that build never touched. Three replaced or altered a function it was calling (section 3).
- **One of those three changed what a July-build call did.** Once `20260902191508` was applied, every tenant AI call's cost increment also wrote or refreshed a recovery marker that no deployed code consumed until the release. Cost accounting itself was unchanged.
- **Nothing was checking.** `docs/runbooks/migrations.md` does not ask for a migration to be compared with the build production is running, and this audit found no check that does; review runs against `dev`. The three function replacements were safe because each kept its name, arguments and grants, and because the old callers tolerated the new behaviour.
- The policy question, whether the production database may run ahead of the build and by how much, is the operator's decision and is tracked in #691.

## What was compared

| | |
|---|---|
| Production build during the window | `2f3ca7dd44af65556dd47b240e1465b345955a1b`, tip of `release/0.9.4`, committed 2026-07-29 |
| End of the window | 2026-11-17, release of `64c00a8d` (D-406) |
| Schema delta | migration files on `dev` (`1d94f089`) that are absent from the tree at `2f3ca7dd` |

The delta is 19 added files, with none modified or removed:

```bash
git fetch --depth=1 origin refs/heads/release/0.9.4:refs/remotes/origin/release/0.9.4
for app in main rag; do
  comm -13 \
    <(git ls-tree --name-only origin/release/0.9.4 "apps/$app/supabase/migrations/" | sort) \
    <(git ls-tree --name-only origin/dev "apps/$app/supabase/migrations/" | sort)
done
```

A migration's version is the time its file was generated, not the time it reached production. Apply times are known only where a record states them:

- Main, the 16 migrations up to `20260902224515`: in the production ledger by 2026-10-19 (#614; #605 counted 204 of 205 applied). The repository does not record when each was applied.
- Main, `20260907030924`: applied on 2026-11-17, immediately before the release (D-406, #605). It never ran against the July build.
- RAG, `20261019201736`: applied to the live RAG database on 2026-10-19, before its merge (#562, following D-363).
- RAG, `20260902082656`: no apply record found. D-363 has RAG migrations applied before merge, which would put it at about 2026-09-02.

#614 measured the main app's revision. The RAG app's production revision during the window was not measured. The two RAG rows in section 3 do not depend on it: the retrieval route calls `match_knowledge_chunks` by RPC both in July and on `dev`, and the retention job is byte-identical from `fbfaa8f3` (2026-07-09) until `7ac57cfb` (2026-10-19).

All `apps/…` paths and line numbers below refer to the tree at `2f3ca7dd` unless they name a migration in the delta.

## 1. `email_log` and `email_suppressions` in the July build

### What `20260902224515` removed

From `authenticated`: `SELECT` on both tables, which was the only non-service grant either table had (`20260602000000_email_notifications.sql:73,106`), and the tenant-member `SELECT` policies. From `anon` and `PUBLIC`: nothing they held. `service_role` kept `SELECT, INSERT, UPDATE, DELETE` and bypasses row-level security, so the new `USING (FALSE)` policies do not reach it. The grants snapshot diff in `c1cb01f4` shows exactly two removed lines, both `GRANT SELECT … TO authenticated`.

So the question is whether the July build sent any Data API request for either table carrying a user's token or the anon key. It was answered from both ends.

### Forward: every client that carries a non-service credential

`apps/main/src` constructs a Supabase client in nine places. Two use a service key: `lib/db/service-role-client.ts:32` (main database) and `lib/db/rag-read.ts:25` (RAG database). Seven use the anon key, with or without a user token: the four factories in `lib/auth/ssr-client.ts` (`:221`, `:239`, `:258`, `:288`) and three inline clients in `app/api/groups/invite/[token]/route.ts:150,281` and `app/api/groups/invite/[token]/rsvp/route.ts:23`.

Everything those seven clients do, across the 16 files that hold one:

| Use | Where |
|---|---|
| Auth service calls only (`getUser`, `getClaims`, `signOut`, `signInWithOAuth`, `exchangeCodeForSession`) | `app/api/auth/{signout,oauth-initiate,callback,signup/complete,microsoft-email-verify,microsoft-email-prompt}/route.ts`, `proxy.ts`, `lib/auth/{resolve-post-login,get-cached-user,assert-platform-admin,authenticate-user,verify-identity}.ts`, both group-invite routes |
| `SELECT` of the caller's own row in `public.users` | `app/api/auth/me/route.ts:32`, `lib/db/factories.ts:93`, `lib/auth/assert-permission.ts:127` |

No such client leaves its file except as an argument to `verifyIdentity` (auth only) and `loadMembership` (the `users` select). None calls an RPC or writes. The build has no browser-side Supabase client, the browser extension calls only the auth token endpoint, and `apps/rag` talks to a different database that has neither table.

Every other client in the build is therefore `createServiceRoleClient()`, `tenantClient(ctx)` (a proxy over it, `lib/db/tenant-client.ts:135`) or the `db` that `withPlatformAdminAudit` hands out (`lib/db/platform-admin-client.ts:191`).

### Backward: every access site

Every textual reference to either table under `apps/main/src`, traced to the client it runs on.

| Site | Operation | Client |
|---|---|---|
| `app/api/admin/resource-utilization/route.ts:88` | `email_log` select | `withPlatformAdminAudit` (`:44`) |
| `app/api/email/unsubscribe/route.ts:34` | `email_suppressions` upsert | service role (`:33`) |
| `app/api/webhooks/resend/route.ts:60,84,95,107,128` and `:99,131` | `email_log` select, update; `email_suppressions` upsert | service role (`:51`) |
| `inngest/abuse-recompute-nightly.ts:203` | `email_log` select | `withPlatformAdminAudit` (`:62`) |
| `inngest/email-bounce-rate-monitor.ts:32` | `email_log` select | service role (`:19`) |
| `inngest/group-reminder-cadence.ts:143` | `email_log` select | service role (`:44`) |
| `inngest/data-retention-purge.ts:64` via `:111,129` | `email_log` select, delete | service role (`:185`) |
| `lib/db/factories.ts:220` | `email_log` select | service role (`:218`) |
| `lib/email/inbound.ts:100` | `email_log` select | caller's `db`: `app/api/webhooks/resend-inbound/route.ts:92`, service role (`:74`) |
| `lib/email/soft-bounce-retry.ts:117,139,147` | `email_log` select, update; `email_suppressions` upsert | caller's `db`: `inngest/email-soft-bounce-retry.ts:30`, service role |
| `lib/groups/delete-group.ts:22` | `email_log` update | service role (`:14`) |
| `lib/groups/send-invitation-email.ts:40` | `email_log` insert | caller's `svc`: `app/api/groups/route.ts:192` and `app/api/groups/[id]/invitations/route.ts:176`, both service role |
| `lib/email/send.ts:156,272` and `lib/email/rate-limit.ts:55,73,90,108,125` | `email_suppressions` select; `email_log` insert, select | the `db` passed to `sendEmail`, below |

`sendEmail` is the one shared path, so each of its callers was traced:

| Caller | Client passed |
|---|---|
| `app/api/tenant/email-templates/[type]/send-preview/route.ts:120` | service role (`:78`) |
| `app/api/admin/email-samples/route.ts:278` | `withPlatformAdminAudit` |
| `lib/tasks/send-reminder-email.ts:172` | from `lib/cron/task-reminders-fire.ts:134`, service role (`:72`) |
| `lib/personas/tools/handlers/email-customer.ts:117` | from `lib/chat/run-generation-loop.ts:250,320`, service role (`app/api/chat/route.ts:290`) |
| `lib/groups/send-invitation-email.ts:192` | service role, as above |
| `lib/email/soft-bounce-retry.ts:288` | service role, as above |
| `inngest/abuse-state-transition-notify.ts:163` | `withPlatformAdminAudit` (`:64`) |
| `inngest/precruise-generate-and-send.ts:573`, `inngest/compliance-nightly.ts:414`, `inngest/group-reminder-cadence.ts:222`, `inngest/quote-estimate-expiry-sweep.ts:257` | service role |
| `lib/email/notifications.ts:78` (`sendTenantNotification`) | nine callers: `withPlatformAdminAudit` in `app/api/admin/tenants/[id]/{review,terminate}/route.ts` and `inngest/sub-host-review-sla-monitor.ts`; `tenantClient(ctx)` in `app/api/onboarding/branding-skip/route.ts` and `app/api/groups/[id]/broadcast/route.ts`; service role in `app/api/webhooks/resend-inbound/route.ts` and `inngest/{persona-addendum-screen,persona-addendum-rescreen-nightly,custom-domain-reverify}.ts` |
| `lib/email/send-breach-notifications.ts:100,128` | no caller in the build |

### Indirect paths

- No function, view or trigger in the July migrations references either table. Their only mentions are table definitions, indexes, policies, grants and foreign keys, so no RPC reaches them with the caller's privileges.
- No select string embeds either table through another one.
- The non-service clients issue no writes, so no trigger or foreign-key action runs on their behalf.

### A correction to #614's premise

#614 says D-383's companion work "migrated readers and writers onto service clients" after the production cut. No reader had to move. The application changes in `c1cb01f4` added tenant predicates to paths that were already service-role, and moved `email_log` from `tenantClient`'s pass-through set to its tenant-scoped set.

## 2. Mitigation decision

Not triggered. The criterion applies only if section 1 found a non-service reader or writer, and it found none.

## 3. The nineteen migrations

"Additive" means the migration only creates objects, or adds columns, constraints and indexes that a row written by the July build satisfies without knowing about them.

| # | Migration | What the July build could see | Class |
|---|---|---|---|
| 1 | `20260814034826_help_sessions_started_at_idx` | New index on `help_sessions` | Additive |
| 2 | `20260814041302_help_docs_storage_tenant_select` | Creates the private `help-docs` bucket if absent; adds a tenant-scoped read policy on its objects. The build already wrote to that bucket under `tenant_<id>/…` with the two allowed file types (`inngest/help-docs-pdf-generate.ts:56-60`, `inngest/help-docs-docx-generate.ts:155-160`) | Additive |
| 3 | `20260814155007_help_sessions_purge_orphans` | New service-only function | Additive |
| 4 | `20260814195417_add_tenant_search_indexing` | `tenants.search_indexing_enabled`, `NOT NULL DEFAULT FALSE` | Additive |
| 5 | `20260831210837_precruise_send_claim` | Nullable columns on `pre_cruise_email_content` and `email_log`; three checks and a partial unique index on `email_log` that bind only non-null values of the new columns; four new service-only functions | Additive |
| 6 | `20260901053127_fix_email_dispatch_start_ambiguity` | Replaces a function created by 5 | No July caller |
| 7 | `20260901054431_fix_email_rpc_name_resolution` | Replaces three functions created by 5 | No July caller |
| 8 | `20260901063425_isolate_email_provider_dispatch` | New table `email_provider_dispatch`, cascading from `email_log`; unique index on `email_log (id, tenant_id)`; a check that the provider columns from 5 stay null; more functions of the same family. Its backfill touches only rows with an idempotency key, which the July build never wrote | Additive |
| 9 | `20260901065355_fix_email_prepare_v2_visibility` | Replaces a function created by 8 | No July caller |
| 10 | `20260901074338_clarify_email_provider_dispatch_retention` | Comments | None |
| 11 | `20260902191508_usage_limit_state_outbox` | Two columns on `usage_limit_events` (one defaulted, one nullable); new table `usage_limit_state_evaluations`; five new functions; **replaces `increment_tenant_ai_cost`** | **Replaces a called function: compatible, with a side effect** |
| 12 | `20260902205406_usage_limit_email_daily_window` | Reshapes the table from 11, adds a trigger on it, drops and recreates two functions created by 11 | No July caller; 11's marker write keeps working (below) |
| 13 | `20260902211755_usage_limit_email_state_rollout` | Index; replaces the trigger function and one function from 11 | No July caller |
| 14 | `20260902214154_usage_limit_email_downgrade_ordering` | Replaces functions created by 5 and 11 | No July caller |
| 15 | `20260902220915_usage_limit_email_markerless_recompute` | Replaces a function created by 11 | No July caller |
| 16 | `20260902224515_email_tables_service_only` | D-383: removes `authenticated` read access to the two email tables | Access removal; no July reader (section 1) |
| 17 | `20260907030924_resend_event_ordering` | Two nullable columns and a pair check on `email_log`; new function | Additive, and applied only with the release |
| 18 | RAG `20260902082656_relocate_vector_and_trgm_extensions` | Moves `vector` and `pg_trgm` to the `extensions` schema; **alters `match_knowledge_chunks`** | **Alters a called function: same behaviour** |
| 19 | RAG `20261019201736_retrieval_log_aggregate_occurred_at` | **Replaces `aggregate_retrieval_log_pre_cutoff`** | **Replaces a called function: same outcome for the July caller** |

### The three functions changed under a build that was calling them

These are the complete set: the RPC names called anywhere in the July `apps/main/src` and `apps/rag/src`, intersected with the functions the delta creates, replaces, alters or drops, give exactly these three.

**`increment_tenant_ai_cost` (11).** Called by `apps/main/src/lib/ai/call-wrapper.ts:257` on every tenant AI call, inside `safeAwait`, so an error would have failed the call. The replacement (`20260902191508:52-81`) keeps the name, argument names and types, return type and grant. It adds two things:

- A guard that the caller is `service_role`. The July caller is.
- An upsert of one row into `usage_limit_state_evaluations` for the tenant, the `ai_cost` dimension and the billing period. This was checked against each later shape of that table. The unique constraint that 12 recreates under the same name (`20260902205406:40-41`) still matches the function's `ON CONFLICT`. The check 12 adds accepts a non-email row with no evaluation day. The trigger returns non-email rows unchanged (`20260902205406:50-52`, `20260902211755:33-35`).

Under the July build the cost increment was unchanged, and each tenant gained one pending marker per billing period in which it made an AI call. Only the newer build consumes markers (`recoverPendingStateEvaluations`, `apps/main/src/lib/abuse/state-machine.ts:140` on `dev`), so they waited for the release. Draining one re-evaluates that period's own metrics row and deletes the marker (`20260902220915:118-127,200-206`). The July build had been advancing the same state itself after every call (`lib/ai/call-wrapper.ts:369`, `lib/ai/stream-wrapper.ts:250`), so a drain should have found nothing to change. Where it did find something, it would have recorded and dispatched a usage-limit transition for a past billing period. Whether any did is not visible from the repository.

**`aggregate_retrieval_log_pre_cutoff` (19).** Called nightly at 03:15 UTC by `apps/rag/src/inngest/retrieval-log-aggregate.ts:35` with a cutoff of now minus 90 days. Before the migration every call failed with `42703`, because the function read a column its source table does not have, and the job returned at `:38-40`, ahead of its delete. After it, the function runs but rejects any cutoff that is not a UTC midnight (`22023`). The rolling cutoff never is one, so the job returns at the same line. The outcome for the old build is the same as before: no aggregate written and no detail deleted. The guard is what makes this safe. Without it the old caller would have written partial-day aggregates that later runs could not correct (D-401).

**`match_knowledge_chunks` (18).** Called by `apps/rag/src/app/api/retrieve/route.ts:40`. Only the function's pinned `search_path` changed, from `public` to `public, extensions`, in the same migration and before the extensions moved, so its unqualified `<=>` still resolves. It is the only function in the July RAG schema that uses a `vector` or `pg_trgm` operator at execution time; the indexes and the stored column bind by OID (D-381).

### Other ways a migration can break an older build, and what the delta contains

- **Drops, renames, type changes.** None on an object that existed in July, apart from the two `SELECT` policies in section 1. The two `DROP FUNCTION` statements in 12 remove functions first created by 11.
- **New constraints on existing tables.** All on `email_log` (5, 8, 17). Each is satisfied by a row that leaves the new columns null, which is all the July build wrote.
- **New triggers.** One, on a table the delta itself created.
- **New foreign keys to existing tables.** Only from tables the delta created. No new relationship joins two pre-existing tables, so no existing embedded select became ambiguous.

## 4. Policy: may the database run ahead of the build?

Undecided, and not decided here. It is the operator's call and is tracked in #691 with the options.

What exists today already assumes the database leads: migrations reach production through an operator step that is separate from deploys (`docs/runbooks/migrations.md` item 6), expand comes before the code that uses it (item 7), and RAG migrations are applied before merge (D-363). No rule bounds how long the lead may last, and none requires a migration to be compatible with the build production is actually running.

By the repository's account the two are level today: `dev` carries no migration newer than the 19 above.

## 5. `scripts/check-production-version.sh`

#614 noted that the script could not pass against production because the July build's health response had no `commitSource` field (`:44` requires `"vercel"`). That interim ended with the 2026-11-17 release.

The script still cannot verify that release. It was uploaded with the Vercel CLI, and D-406 records that `/api/health` reports `commit: "unknown"` for CLI uploads, which the script rejects (`:44-51`). The hosted revision was confirmed from the Vercel deployment record instead. This audit could not re-measure the endpoint, so that statement rests on D-406. Until a deploy reports its commit, a pass from this script must not be cited as evidence for production.

## Not verified here

Each needs read access to production, which this audit did not have.

- When each of the 16 main migrations, and RAG `20260902082656`, was applied. The length of each one's exposure to the July build is therefore bounded only by its version date and 2026-11-17.
- Whether draining the `ai_cost` markers after the release produced any usage-limit transition for a billing period before November 2026. The check is `usage_limit_events` rows created on or after 2026-11-17, compared with the billing period each belongs to.
- Which revision the RAG app was serving during the window.
