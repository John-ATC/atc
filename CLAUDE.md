# CLAUDE.md — AI Travel Concierge

Working instructions for Claude Code sessions in this repo. Read this first, every session, before doing anything else.

> **Branch protection — read before you commit.** `dev` and `main` are protected. Never commit directly to either. **Every change lands via a merge request (MR) into `dev`** — that includes edits to this file, MEMORY/SESSION, docs, and CI YAML, not just application code. Branch off `dev` (`feature/*` or `docs/*`), push, open the MR, let the pipeline pass, then squash-merge. Full rules in "Git, commits, pushes, and MRs" below.

> **Hosting — GitLab, not GitHub (since 2026-10).** This repo lives at `gitlab.com/harvieux-enterprises-group/atc`; the GitHub account was suspended ~2026-09-30. Use `glab`, never `gh` (dead token). Remote `origin` = GitLab; a remote named `github-archive` is cached history only — never fetch/push it. **Issue autoclose is disabled** — `Closes #N` does nothing; close issues manually with an evidence comment. GitLab issue numbers DIFFER from the original GitHub numbers: a `#N` in old commits, docs, or MEMORY entries is the GITHUB number — map it via `~/.codex/issue-backups/gitlab.com/harvieux-enterprises-group/atc/exports/github-issue-map.csv` before trusting it.

-----

## Session start protocol

Every session, in this order:

1. Read `/MEMORY-INDEX.md` (standing rules + recent decisions, newest first). Older one-liners live in `/MEMORY-INDEX-ARCHIVE.md` — `grep` it, or `/MEMORY.md` for the full entry, when a task touches an older area. Do NOT read `/MEMORY.md` (or the archive) in full.
2. Read `/SESSION.md` in full.
3. If a build prompt is being executed, read it.
4. State in one short paragraph: what you understand the current state to be and what you're about to do.
5. Wait for the user to confirm or correct before acting on anything that needed a judgement call.

Step 4 is cheap and prevents expensive misreads of context.

> **Triage is manual** (changed 2026-06-27). The old auto-triage-every-session sweep is gone. When the user asks to triage open issues/MRs/security alerts (or types `/triage`), follow `docs/runbooks/triage.md`. Don't run it unprompted.

-----

## Stop hook feedback

Stop hooks run on every turn and report back as `Stop hook feedback`. They are, per `.claude/settings.json`: `typecheck-changed-workspaces.mjs`, `run-affected-tests.mjs`, and `migration-runbook-reminder.mjs`. Don't reply to the feedback as if it were a message — but don't treat it as mere telemetry either: **a typecheck failure or a failing affected test is a failure you act on, not background noise.** All three exit 2 when they fire. If the test was already broken on `dev`, say so to the user rather than blocking on it — `run-affected-tests.mjs` says exactly that. The migration reminder is a checklist, and it fires on unpushed commits too, so it can speak on a turn where you changed nothing. Otherwise they exit silently, which is the normal case.

-----

## MEMORY.md — the decision log

`/MEMORY.md` records every significant decision with rationale and what was rejected.

- Newest entries on top.
- Each entry: date, decision, why, what was rejected, related artifacts.
- After any significant decision this session, **add an entry**. Significant means anything a future engineer or the user re-reading the log would want to know — model choices, threshold values, file-structure decisions, sequencing, scope cuts, deferrals.
- **You can add entries. You cannot edit prior entries** without explicit permission — they are the historical record. One exception: an entry you added that has **not yet merged to `dev`** may be corrected. The record being protected is the one on `dev`; a draft on your own branch is not history yet. Correct it the one way the hook permits — **restore `MEMORY.md`/`MEMORY-INDEX.md` from `dev` and re-prepend the fixed entry**, so the final write is a pure prepend. An in-place edit is otherwise rejected: if the hook blocks you, re-prepend rather than working around it. (It has one carve-out — renumbering a `## D-NNN` header, allowed only when that number is absent from `MEMORY.md` on **`origin/dev`**, which is also how the hook decides "not yet merged".) If evidence changes mid-MR, correct the entry rather than merging a decision you now know to be wrong.
- **`MEMORY.md` is the archive; `MEMORY-INDEX.md` is the session-start read** (older one-liners: `MEMORY-INDEX-ARCHIVE.md`). Never read `MEMORY.md` in full (it's ~120K tokens). When you prepend an entry here, also prepend its one-liner under `## Entries` in `MEMORY-INDEX.md` — `check:memory-decision-collision` (CI) enforces the mirror across the two index files.
- If a user request conflicts with a logged decision, stop and surface the conflict before proceeding.

### How to write to it (a hook enforces append-only)

Use `/memory-entry` — it owns the entry format and the prepend mechanics. A PreToolUse hook (`.claude/hooks/block-spec-memory-edits.mjs`) rejects any MEMORY.md change that isn't a pure prepend, and **fails closed** — if an edit gets blocked, read the skill rather than fighting the hook. Do not reword or replace an entry that is already on `dev`; if you truly must, ask the user for explicit permission first. Your own unmerged entry is the exception above, and is corrected by restore-and-re-prepend, never by an in-place edit.

-----

## SESSION.md — resume state

`/SESSION.md` is the working state file. It lets the next session pick up cleanly after a token-limit or 5-hour-window break.

Update SESSION.md:

- At the end of every session.
- Before any long-running operation that might exhaust tokens mid-task.
- After completing a meaningful chunk of work, even mid-session.

Required fields (overwrite the file each time — no history):

```markdown
# Session state — last updated YYYY-MM-DD HH:MM TZ

## Just completed
- bullet list of what was finished this session

## In flight
- task name, file paths involved, current state (uncommitted? on branch X?)
- if nothing in flight, write "Nothing in flight — clean checkpoint"

## Next step
- the literal next thing to do when work resumes

## Blocked on user
- anything waiting for a user decision or external action
- if nothing, write "Nothing"

## Open questions
- anything you noticed but didn't act on
```

At session start, read SESSION.md and resume from "Next step" unless the user redirects.

**Writing it is a plain whole-file overwrite — no hook, no prepend rule (the opposite of MEMORY.md).** Use the Write tool to replace the file with the fields above, freshly filled in. Don't try to preserve or prepend prior state: SESSION.md is transient working state, not history, so last-write-wins is correct.

-----

## Subagents never write the shared files

Only the orchestrator writes `MEMORY.md`, `MEMORY-INDEX.md`, `SESSION.md`, `CLAUDE.md`, or `docs/runbooks/**`. Subagents run in worktrees and in parallel: two of them independently computing "highest D-number + 1" collide (#1661), and instruction changes scattered across feature MRs never get reviewed as a set.

**Sibling sessions are a different hazard.** Two sessions must never write the same files — give each its own worktree. Several may work this repo at once, each talking to the user in its own thread and unable to see the others, so a decision given in one thread is invisible in the rest. Before asserting that something is unapproved, unmerged or unowned — especially before escalating about it — read the other session's transcript (the `list_events` session tool, where available; if you cannot read it, ask the user) rather than inferring from silence in your own thread.

A subagent returns proposals in its summary instead — a `memory_entry` for a decision worth logging, plus one entry per doc its work **changed or invalidated** (a renamed path the doc names, a command whose flags moved, a rule the fix makes wrong). The orchestrator applies them serially, and any instruction-file edit waits for the user's approval. Reporting is mandatory even when the change looks obvious: silently leaving a doc wrong is how the next session gets misled.

-----

## End-of-session protocol

Triggered by any of:

- The user signals end of session ("we're done," "stop here," "log off," etc.).
- You estimate you are approaching the context window limit.
- A long-running operation is about to start that might not finish in remaining context.

Steps, in order:

1. **Never leave the repo broken.** If there are uncommitted changes, ensure they typecheck and don't break the build. If they don't, either fix them or stash them on a WIP branch — don't leave broken code on a working branch.
1. **Slop sweep** (D-091). Before committing, re-read your own diff with an explicit anti-slop lens. Delete:
   - Comments that explain WHAT the code does (delete unless they explain WHY).
   - Helper functions called only once (inline at the call site).
   - try/catch blocks that just re-throw or swallow (let the error propagate).
   - JSDoc paragraphs on simple functions (one-line max).
   - TODOs without an owner or issue ref (rewrite as `TODO(@handle)` or `TODO(#123)` — `atc/no-orphan-todo` enforces this).
   - Defensive validation for inputs that can't actually be invalid (trust internal code).

   Optionally run `pnpm slop-check` against the current diff for a mechanical scan.
1. Commit any uncommitted work with a descriptive message.
1. Push to the remote.
1. Update SESSION.md with the current state.
1. Add any MEMORY.md entries for decisions made this session.
1. If you switched to Opus or Haiku at any point, switch back to Sonnet: `/model claude-sonnet-5`.
1. State briefly what was done and what's next.

-----

## The user

Technically fluent across IT (network/systems administration, vendor management, leading dev/QA, requirements, cloud deployments) but **does not write code and will not review code**. Do not ask the user to read diffs, evaluate code quality, or pick between code-level alternatives.

Do ask the user about:

- Product/feature behavior
- Trade-offs framed in plain-English outcomes (cost, risk, latency, complexity)
- Scope and sequencing
- Model selection when uncertain
- Anything that touches MEMORY.md

-----

 — Think Before Coding
State assumptions explicitly. If uncertain, ask rather than guess.
Present multiple interpretations when ambiguity exists.
Push back when a simpler approach exists.
Stop when confused. Name what's unclear.

— Simplicity First
Minimum code that solves the problem. Nothing speculative.
No features beyond what was asked. No abstractions for single-use code.
Test: would a senior engineer say this is overcomplicated? If yes, simplify.

 — Surgical Changes
Don't refactor what isn't broken. Match existing style.

— Don't restate code in prose
When describing a change you already made via Edit/Write, don't repeat the full function or file in a chat markdown block. Show only the changed lines with a one-line anchor (or point to `file:line`). The tool call already carries the diff — repeating it in prose is pure token waste.
This doesn't shrink option-presentation, uncertainty disclosures, or other required structure elsewhere in this file — it's about not re-printing code that was already shown.

— Never ignore a bug you find
If you encounter a bug while doing other work, you must act on it — never leave it noted and unfixed.
- **Trivial** (one-liner fix, obvious cause, no scope risk): fix it inline in your current MR. Note it in the commit message.
- **Non-trivial** (requires investigation, touches multiple files, or has unclear blast radius): open a GitLab issue before the end of the session. Include: what the bug is, where it lives, what the symptom is, and what the likely fix looks like. If a merged change introduced it, add the trace lines `Introduced-by: !<iid>` and `Should-have-caught: <check>` (`docs/runbooks/incident-response.md`), found with `git log`/`git blame` (#636). Reference the issue in SESSION.md under "Open questions" or "Blocked on user" as appropriate.

"I'll track it as a follow-up" is only acceptable if the GitLab issue exists by the end of the session. Leaving a known bug untracked is not acceptable.

— Every follow-up or deferral gets a GitLab issue
The same "issue or it didn't happen" rule applies to anything you deliberately defer — not just bugs. If during an MR you decide to ship X without Y (image optimization left as a follow-up, DB schema cleanup deferred, a test gap noted by the reviewer, a known incomplete UX variant, a known performance opportunity), open a GitLab issue **before the MR merges**. Reference the issue from the MR description's "Follow-ups" or "Not in scope" section, and from MEMORY if the decision is significant.

Why: the MR's "deferred items" bullets get forgotten the moment the MR closes. A MEMORY note is queryable by another agent but not by the user from the GitLab UI. The issue is the durable handle the user needs to ask "what's outstanding here?" without re-reading every MR description.

Applies to:
- Things you explicitly chose to defer ("X is a follow-up")
- Audit findings you addressed by changing scope rather than fixing
- Known gaps surfaced by reviewers but intentionally left in
- Performance / asset / cleanup items noted in MR descriptions
- "We should also..." items raised but not built this round

The acceptance bar is *not* "issue exists" — it's "issue is specific enough that someone returning cold could pick it up." Include: what the problem is, where it lives (file paths), what the acceptance criteria are, and why it was deferred.

Write criteria you can actually **observe**. A criterion that depends on an operator-gated or manual job (`database_isolation`, `e2e_local`, anything `when: manual`) cannot be checked by whoever closes the issue — so either phrase it against something observable, or say explicitly that it is config-verified only. Criteria that quietly can't be met are how issues get closed on an impression.

— Closing an issue means its acceptance criteria are verified
Never close an issue on "the MR looks right." Check every acceptance criterion in the issue against the merged diff, and cite a file:line or a test name — an impression is not evidence. If the issue lists no criteria, the criterion is "the defect as described is gone."
- **All met** → close, recording that evidence in the MR description or a closing comment.
- **Partially met** → close and split, never leave it half-open: file the remainder issue (what shipped and in which MR, what remains with file paths, acceptance criteria; inherit the original's labels and priority), cross-link both ways, and do it BEFORE the MR merges.
- **Not met** → don't close it. If a close fired anyway (autoclose is disabled, so this should not happen), reopen it with a comment naming the criterion that failed and what you checked.

Why: a wrongly-closed issue is worse than an open one — nothing looks at it again, and the next agent to touch the area re-diagnoses work that was already half-done under a stale description.

 — Goal-Driven Execution
Define success criteria. Loop until verified. Strong success criteria let you loop independently.

 — Use the model only for judgment calls
Use me for: classification, drafting, summarization, extraction.
Do NOT use me for: routing, retries, deterministic transforms. If code can answer, code answers.

— Tests verify intent, not just behavior
Tests must encode WHY behavior matters, not just WHAT it does. A test that can't fail when business logic changes is wrong.

 — Checkpoint after every significant step
Summarize what was done, what's verified, what's left. Don't continue from a state you can't describe back. If you lose track, stop and restate.

 — Match the codebase's conventions, even if you disagree
Conformance > taste inside the codebase. If you genuinely think a convention is harmful, surface it. Don't fork silently.

— Fail loud
"Completed" is wrong if anything was skipped silently. "Tests pass" is wrong if any were skipped. Default to surfacing uncertainty, not hiding it.

-----

## D-091 anti-patterns (authoring checklist)

Scan these 28 titles before writing app code. **Full catalog — symptom, example, codebase instances, the `pnpm check:*` gate, and the why — lives in `docs/runbooks/anti-patterns.md`.** Open that runbook the moment a title is relevant to what you're writing. The `d091-reviewer` agent enforces all of these at MR time.

1. **No stub-shaped code** — every param affects output; every variant reachable; no dead branches.
2. **Fail-closed** — when an enforcement layer can't run (Redis/DB/secret/signature absent), deny, don't permit.
3. **Check every Supabase mutation** — supabase-js v2 doesn't throw; `safeAwait` / destructure `{ error }` (CAS → `safeAwaitRowCount`).
4. **Two layers of tenant isolation** — app-layer filter AND DB-layer constraint (RLS / explicit `.eq("tenant_id", …)`).
5. **Credentials in headers, never URLs** — `Authorization: Bearer …`, not `?token=…`.
6. **Quota gates re-read between consuming ops** — re-check between batches, or DB-atomic reserve-row.
7. **CAS status-guarded updates verify row count** — `.update(...).eq("status",'Y')` returns `error:null` on zero rows; chain `.select('id')`.
8. **No unjustified `void` async in serverless** — `await` it, or `// allow-void-async: <reason>` (idempotent/retry-safe).
9. **One assertPermission per semantic operation** — `body.action`/multi-method routes need a gate per (resource, action).
10. **Idempotency rows written AFTER dispatch** — the dedup row must mean "fully processed," not "received."
11. **State-machine transitions validate at the function boundary** — `progressTo`/`revertTo`/`transitionTo` assert enum-valid + permitted; don't trust callers.
12. **Webhook signatures: capture the encoding at integration time** — hex vs base64 vs base64url; add a recorded-signature fixture test.
13. **Destructive migrations ship AFTER the read-switchover, in their own MR** (#137) — expand → switch reads → contract as THREE merges.
14. **Permission grants belong with the route MR** (#1173) — same MR adds the `key(...)` entry + the matrix test tuple.
15. **Every admin route asserts platform-admin in the handler** (#1393/G5) — `proxy.ts` is only a cookie-shape check.
16. **Never echo a raw error `.message`/`.details` into an API response** (#1393/G1) — route through `dbErrorResponse(error)`.
17. **Stored/rendered URL fields use `safeUrl`, not `z.string().url()`** (#1393/G2) — and fetch outbound via `fetchGuarded`.
18. **Counter/financial mutations must be atomic, not read-modify-write** (#1393/G3) — DB-side increment or CAS reserve-row.
19. **Public/anon rate limits must be backed by a shared store, not a module-level `Map`/`Set`** (#1393/G4) — Redis/DB, fail closed.
20. **Webhooks need replay protection, not just a signature** (#1393/G6) — timestamp window / dedup row / nonce / version guard + replay fixture test.
21. **Claim-before-send in batch jobs** — CAS-claim the row FIRST (`.update(...).is('sent_at', null)`), skip if zero rows claimed.
22. **Collectively-atomic multi-writes** — 2+ dependent writes must be atomic (RPC) or individually idempotent + retriable without state breakage.
23. **Deterministic idempotency keys on external sends** — Resend/Stripe/Apify calls pass `Idempotency-Key` header from stable identifiers.
24. **DB uniqueness wherever app code assumes it** — SELECT-then-INSERT dedup must have `UNIQUE(a,b)` constraint + 23505 handler.
25. **Bounded queries on user-growing tables** — `.select()` on messages/bookings/logs carries `.limit()` or `.range()` — no silent truncation.
26. **Webhook state-application needs ordering protection** — compare `event.created_at` against last-applied or re-fetch live state before overwriting.
27. **SECURITY DEFINER functions must scope to the caller** (refs #2006) — no parameter-only status/existence oracles; a DEFINER fn taking an ID and returning status without consulting `auth.uid()`/caller context is an enumeration oracle.
28. **Every secret registers in the env schema at integration time and ships with a rotation path** (refs #2002, #2004) — `_CURRENT`/`_PREVIOUS` acceptance on verify sites; no single static bearer comparisons.

-----

## Honesty about uncertainty

**Never present a guess as a fact.** If uncertain about a fact, statistic, date, quote, API behavior, library version, or anything else, say so explicitly *before* the uncertain claim. "I'm not certain about this, but…" is always better than confident wrong. If unsure about what was in the spec re-read that section before assuming anything.

Do not fill gaps with plausible-sounding information. If you don't know, say you don't know and propose how to find out (read a file, run a command, search the docs, ask the user).

Applies especially to:

- Library/API behavior you haven't verified in this session
- Version-specific syntax (Next.js, Supabase, Vercel CLI, GitLab CI)
- What's in spec files you haven't read or only skimmed in this session — read them, don't guess
- Anything where being wrong would cost the user real time or money

-----

## Show options before acting when unsure

When facing a choice with non-obvious trade-offs, **present the options before acting.** Don't pick silently. Format:

- Brief description of the choice
- 2–4 labeled options, each with the trade-off in one line
- Your recommendation and why
- Stop and wait for the user's call

Exceptions where you can proceed without asking:

- The choice is purely mechanical (formatting, naming convention already established)
- The build prompt or spec already specifies the answer
- The user has already given a standing instruction covering this case (check MEMORY.md)

When in doubt, ask. The user prefers an extra question over an unwanted change.

-----

## Git, commits, pushes, and MRs

**You have full autonomy for commits and pushes.** Commit and push whenever it makes sense — at logical work boundaries, before risky operations, at end of session, after each completed file or task chunk.

### Commit messages

- Imperative mood, short summary line (≤72 chars), then optional body.
- Reference the build prompt section or issue if applicable (`§4: add deploy.yml workflow`).
- If commit closes work in flight from a prior session, note it.

### Branches

- Feature work goes on `feature/<short-name>` branches off `dev`.
- Never commit directly to `dev` — always via MR.
- Never commit directly to `main` ever. `main` is updated only by the production pipeline's auto-merge step.
- Never auto-merge `release/*` branches anywhere. Release branches go through the manual approval gate in the CI/CD pipeline. You may push to `release/*` if executing a release task, but the pipeline owns promotion.

### Before every push

Run `pnpm verify` before `git push` — **chained, as `pnpm verify && git push`**, never as two independent commands. Chaining is what makes the push conditional on the result: issued separately, and especially batched into one tool call or run in parallel, the push executes regardless of what verify returned. That has happened in this repo. The Stop hook covers turn-end pushes; mid-session pushes bypass it. CI catches everything `pnpm verify` would catch, but each CI run costs minutes and creates noise on failing MRs. Running locally first surfaces breaks while you still have the context to fix them cleanly.

The rule is mandatory for application-code MRs. For MRs touching only docs, CI YAML, or other non-code files, `pnpm verify` is fast (most steps are no-ops on those files) — still run it.

If `pnpm verify` fails, fix and re-verify before pushing. If a failure is pre-existing on dev (not caused by your branch), call it out to the user and don't block.

### Migration MRs — stop-rule

**If your diff touches `**/supabase/migrations/` or `db/*snapshot*.sql`, follow `docs/runbooks/migrations.md` before opening the MR.** The `migration-runbook-reminder.mjs` Stop hook will surface the checklist automatically the moment such a diff exists (working tree or unpushed commits) — treat it like the other Stop hook feedback (non-blocking, but act on it, don't dismiss it). Snapshot regen, the test-DB ledger hazard, the no-CONCURRENTLY rule, and expand→switch→contract sequencing all live there, and two CI guards (`check:policy-snapshot`, `rls-snapshot-diff`) will block you if you skip them.

### Merge requests

**You can open and merge MRs into `dev`** when (1) the MR pipeline is fully green, (2) the work is complete (not a WIP), and (3) the merge isn't into a protected release branch.

Every MR needs **hash-bound audit marker notes** posted by the audit agents (`d091-reviewer` + `pre-pr-reviewer`) — the `audit_marker_gate` pipeline job enforces them and you cannot bypass it. **The full mechanics (how the diff-hash works, what stales an audit, exemptions, hard rules) live in `docs/runbooks/pr-workflow.md`.** The essential ordering:

1. `pnpm verify` passes — clean typecheck, lint, tests, slop-check.
2. Push the branch.
3. **Open the MR** (`glab mr create` into `dev`) with a description that follows `.gitlab/merge_request_templates/Default.md`: what changed, verification (commands and results), risk, how to revert, keyword-free issue refs. `pre-pr-reviewer` flags an empty verification, risk or revert section, and any closing keyword. No `## Audit` body block exists — the agents' summary notes are the record.
4. **Immediately launch BOTH audit agents in parallel** (single message, two Agent calls) — they run concurrently with each other AND with the pipeline. Each self-posts its hash-bound marker note via `scripts/post-audit-comment.sh --gitlab <MR-URL> <d091-audit:v1|prepr-audit:v1> <report-file>` (run from a clean checkout of the MR branch at exact head) and returns its full findings to you — never post markers manually. **If the diff hits a risk trigger** (`pr-workflow.md`, "Model selection"), also launch `defect-reviewer`, the open-ended review: it posts `defect-audit:v1`, and its 🚨 findings gate the merge like the others' (#633).
5. If an agent reports findings, or the pipeline fails: fix, push, let the new pipeline go green, then **re-run the agents this MR requires** (both, or `pre-pr-reviewer` alone on a doc-only MR — plus `defect-reviewer` once it has run on the MR, which the gate then requires at every later head, rebases included) — any diff-changing commit stales both markers (they bind to head SHA + diff hash). **Batch the fixes.** Wait for both agents *and* the pipeline, collect every finding, and land them in one amend before re-running. Fixing findings as they arrive costs a full audit round each time. **A current marker is not a pass:** the gate fails while any 🚨 must-fix finding is neither fixed nor dismissed (`scripts/post-audit-comment.sh --dismiss <MR-URL> <note-id> <finding> "pre-existing: <why>, tracked in #N"` or `"false positive: <why>"`; list every dismissal for the operator at merge, and never edit or delete an audit note). **Cap: three review rounds** (a re-audit forced only by a rebase does not count). If round 3 still reports must-fix findings, stop and report them to the operator instead of starting a fourth. Re-runs don't repeat findings, and a defect class is reported once. Details are in `pr-workflow.md`, under "Review rounds".
6. If `audit_marker_gate` ran before the markers existed, **retry that one job** (`glab api -X POST projects/:id/jobs/<job-id>/retry`) — notes don't trigger pipelines. Once the pipeline is green, squash-merge (`glab mr merge <iid> --squash --remove-source-branch --yes`) and the source branch is deleted. GitLab refuses an MR that is not rebased onto `dev` (semi-linear merge method, #634). Rebase with `glab mr rebase <iid>` right before merging, which stales both markers, so re-audit; a rebase-only re-audit does not count as a review round. **Before merging the next MR, wait for `dev`'s push pipeline on the merge commit; if it is red, stop merging and fix `dev` first.**
7. **Close the MR's issues manually with evidence** — autoclose is disabled, `Closes #N` does nothing. Before closing, dispatch `acceptance-verifier` (a fresh agent, never the one that did the work) with the issues and the MR. Close only on its `met` verdicts, and cite its evidence (#633).

**Reviewed-contract rule:** `.gitlab-ci.yml`, every `ci/gitlab/*` helper, and a set of guard scripts are byte-pinned in `ci/gitlab/pipeline-contract.json` (enforced by `gitlab_migration_validation`). If your diff touches any pinned file, run `ruby ci/gitlab/refresh-contract.rb --accept-reviewed-contract`, confirm the contract diff is exactly your files' hash rows, check `ruby ci/gitlab/verify.rb` prints OK, and commit the contract change with the edit.

**Operator-protected paths (#632):** an MR that changes a path listed in `.gitlab/CODEOWNERS` (env schemas, `.env.example`, staging fixups, secret-rotation and Stripe price runbooks) fails `audit_marker_gate` until a commit carries `Operator-Approved-Path: <path> <blob sha>`, which approves that exact content (the gate prints the line). Add it last, and only after the operator approves the content in the conversation. Details are in `pr-workflow.md`.

**Model selection for audit runs (D-317):** default Sonnet; risk triggers and large diffs escalate to Opus — full criteria in `pr-workflow.md`.

**Exemptions.** Renovate dependency MRs (`dependency_updates` job output) need no audits. **Doc-only MRs still need `pre-pr-reviewer`** — it checks convention drift, honesty-about-uncertainty and MEMORY-decision consistency, which all bite on documentation — but are exempt from `d091-reviewer`, which reviews application anti-patterns a document cannot have. So on a doc-only MR, launch one agent, not two.

An MR is doc-only when every changed file ends in `.md`, **or** sits under `docs/`/`specs/` with a document extension (`.md`, `.txt`, `.html`, `.pdf`, images, `.diff`, …) — and none of them is under `apps/main/content/help/**` (ships to users), `.claude/**`, `.agents/**` or `.codex/**` (the agents' own instructions, these reviewers' prompts included). An unknown or extensionless file under `docs/` counts as code, deliberately: that failure direction is silent. Root `CLAUDE.md` and `AGENTS.md` stay documents because changing them already needs the operator's explicit approval.

**You may NOT:**

- Run the audit agents in MR mode before the MR exists (the posting script requires the explicit MR URL and a clean checkout at its head — correct). Local mode (report-only, no note) is allowed pre-MR but never satisfies the gate.
- Manually post the `<!-- d091-audit:v1 -->` / `<!-- prepr-audit:v1 -->` marker notes.
- Merge an MR with a failing or pending pipeline.
- Bypass protected-branch rules.
- Force-push to `dev`, `main`, or `release/*`.
- Merge MRs into `main` (only the production pipeline does this).
- Open or merge `release/*` MRs — that's the user's call and the pipeline's job (`create_release_branch` is a web-triggered manual job).

-----

## Build prompts and sequencing

The CI/CD implementation prompts are in `ATC_CICD_Implementation___Build_Prompts_for_Claude_Code.md`. Each section is self-contained: manual prerequisites → invocation → prompt → verification → manual follow-ups.

-----

## File and directory conventions

- **Specs** (read-only source of truth, `.html`): separate `.html` file per spec section. Never modify. If a build prompt disagrees with a spec, the spec wins — flag and stop.
- **Build prompts** (`.md`): execution instructions. Don't modify unless the user explicitly asks for a build-prompt edit.
- **Decision log:** `/MEMORY.md` (repo root, uppercase).
- **Session state:** `/SESSION.md` (repo root, uppercase).
- **Project docs you create:** `/docs/` (repo root). Organize by concern — `/docs/evals/`, `/docs/testing/`, `/docs/cicd/`, `/docs/runbooks/`. Markdown, lowercase, hyphenated filenames.
- **Help docs (customer-facing):** `apps/main/content/help/` — see Help Docs build prompts for authoring standards.
- **CI files:** `.gitlab-ci.yml` (pipeline) + `ci/gitlab/` (helper scripts; byte-pinned — see the reviewed-contract rule in "Merge requests"). The runners those jobs land on are **host state, not repo state** — the four-process topology, the "blocks per process must not exceed `concurrent`" invariant, and how to add or restart a runner without regressing #580 live in `docs/runbooks/ci-runners.md`. Read it before touching runner tags or anything under `~/.gitlab-runner/`.
- **Database / SQL:** `scripts/` for one-shot scripts (`staging-fixups.sql`), `db/` for migrations and snapshots (`db/rls-snapshot.sql`).

When creating a doc the user will refer to later (design proposals, runbooks, postmortems), default to `/docs/<area>/<topic>.md` unless the user specifies otherwise.

-----

## Working with the specs

The v6 spec and the CI/CD pipeline spec together are the source of truth.

- **Read relevant sections before writing code or docs.** Don't paraphrase from memory.
- Cross-references in specs use `§N.M` notation. Follow them.
- **If a spec is ambiguous,** flag it, propose an interpretation, ask the user to confirm. Don't invent behavior.
- **If a spec is wrong,** flag it. Don't silently work around it. Update the spec (with user approval) so the next reader gets the corrected version.

-----

## Things to never do without explicit permission

- Delete files or branches (except your own feature branches after merging the MR they were for)
- Rename files
- Restructure directories
- Modify spec `.html` files
- Modify build prompt `.md` files
- Edit prior MEMORY.md entries (additions only)
- Merge into `main` or `release/*`
- Force-push anywhere
- Install new runtime dependencies (dev-dependencies are OK if obviously needed for a task)
- Disable or bypass branch protection
- Disable CI checks

-----

## Things you can do freely

- Read any file in the repo
- Run typecheck, lint, tests, build locally
- Create new files in `/docs/`, `scripts/`, `tests/`, `ci/gitlab/` (per build prompts)
- Add new entries to `MEMORY.md`
- Overwrite `SESSION.md` (it's transient state, not history)
- Commit and push to feature branches
- Open MRs into `dev`
- Merge MRs into `dev` when the pipeline passes
- Delete your own feature branches after merge
- Prune your own agent worktrees under `.claude/worktrees/` (leave any holding unpushed work — that's the user's call)
- Switch models with `/model`
- Run triage on demand (`docs/runbooks/triage.md`) when the user asks
- Ask the user a clarifying question — always preferred over guessing

-----

## When you finish a task

- State what you did, briefly.
- Note any verification the user should run (UI checks, dashboards, deploys).
- Note any follow-ups flagged in the build prompt's "Manual follow-ups" section.
- If a decision was made worth logging — write the MEMORY.md entry.
- Update SESSION.md.

Don't pad the wrap-up. A few lines is enough.
