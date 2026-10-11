# PR audit workflow — hash-bound marker mechanics

CLAUDE.md ("Git, commits, pushes, and PRs") carries the ordered workflow and the model-selection rule. This runbook is the detail on *how the audit gate works* — read it when a PR is blocked on the audit check or you're unsure whether a change stales an existing audit.

## GitLab merge requests

For the migrated GitLab project, `audit_marker_gate` is the active audit gate.
Pass the explicit full HTTPS merge-request URL to each independent audit agent.
The producer verifies a clean checkout of the MR source branch and exact head,
then uses the same `ci/gitlab/audit-diff-hash.sh` recipe as the gate: a raw binary,
full-index Git diff from the MR diff base to its source head. It never uses the
GitHub files-API recipe. Bot-authored application and workflow changes require both audits; author names
confer no exemption. The existing documentation-only path exception still applies.
Both marker lines include the full head SHA:

- `<!-- d091-audit:v1 diff:<hash> head:<head-sha> -->`
- `<!-- prepr-audit:v1 diff:<hash> head:<head-sha> -->`

Each auditor writes its report to a file and posts only its own completed audit:

```bash
scripts/post-audit-comment.sh --gitlab "$MR_URL" d091-audit:v1 "$REPORT_FILE"
scripts/post-audit-comment.sh --gitlab "$MR_URL" prepr-audit:v1 "$REPORT_FILE"
```

The script uses the operator's existing authenticated `glab` session, targeting
only the URL's host and project. It checks the returned note body and ID and
fails if the MR moved while preparing the note. `CI_JOB_TOKEN` is used only by
the read-only CI gate. Both consumers paginate all notes. Never post a marker
manually or manufacture one from imported GitHub PR history.

Check without posting using
`scripts/post-audit-comment.sh --gitlab --check "$MR_URL"`. Any changed source
head or diff invalidates both GitLab audits, including a merge or rebase with
an unchanged effective diff. After both audits are present, retry the failed
`audit_marker_gate` job for that exact head using GitLab's job retry action.
A new comment alone does not rerun a failed pipeline job. Preserve required
CI and protected-environment approvals; no skipped or allowed-failure gate is
acceptance. Core gates and database/E2E jobs retain their documented triggers;
web and schedule selectors run only their selected consumer and cannot acquire
an unrelated blocking beta deployment.

The historical GitHub provider instructions below apply only to an explicitly
identified GitHub PR. GitHub PR numbers and history are not GitLab MR IIDs or
native MR review history. Workload routing continues to follow the user-level
agent routing policy; this provider procedure adds no model override.

## GitHub compatibility: the gate

The `pr-audit-section-check` gate passes only when each agent has posted a marker comment whose `diff:<sha256>` matches the PR's current effective diff (sorted filename+patch pairs). Markers:

- `<!-- d091-audit:v1 diff:<hash> -->`
- `<!-- prepr-audit:v1 diff:<hash> -->`

Timestamps are irrelevant — only the hash match. The agents post these themselves via `scripts/post-audit-comment.sh <pr-number> <marker-prefix> <report-file>` (which takes an **explicit PR number** — no ambient `gh pr view` / cwd-branch resolution — and cross-checks that PR's `headRefName` against the checked-out branch, refusing to post on any mismatch); **never post markers manually, and never hand-roll the hash.** The recipe's jq filter lives in exactly two places — the script and the workflow — and must stay byte-identical (a drift-guard step in the workflow enforces it); if one changes, change the other in the same PR. The hash-extraction tail after jq differs cosmetically between the two (Linux vs macOS tooling) but must keep producing the same hex.

The same script also has a **check-only mode**, `scripts/post-audit-comment.sh --check <pr-number>` — it computes the current hash and reports whether each posted marker prefix (`d091-audit:v1`, `prepr-audit:v1`) is current or stale, without posting anything. Use it before deciding whether to re-dispatch the audit agents (see "Merge trains" below) instead of eyeballing hashes.

The comments are **summaries** (scope, finding one-liners, standalone `Status` line) — proof-of-run plus an at-a-glance digest. Full findings (snippets, fixes) are returned by each agent to the invoking session, which acts on them. There is **no PR-body `## Audit` block anymore** — nothing writes one, and nothing gates on it.

## What stales an audit (and what doesn't)

- **`update-branch` (or any merge that doesn't change the effective diff) never stales an audit** — same hash, existing comments stay valid. Don't re-run agents after update-branching a queued PR.
- **A diff-changing commit** (fix-commit, conflict-resolving merge) changes the hash and stales **both** markers → re-run both agents for fresh comments.
- **`BEHIND` is harmless on its own.** A queued PR's effective diff (files API) is pinned to its existing merge-base until you actually update-branch it — dev moving underneath it does not touch the hash or stale its markers. There is nothing to do while a PR just sits `BEHIND`.
- **Same-file sibling overlap legitimately re-hashes.** If a merging sibling PR touches a file this PR also touches, update-branching genuinely changes this PR's diff content (not just line offsets) — that's a real re-audit, not waste (#1671 finding 2: a dev-merge once reintroduced a bug into a queued PR, and only the forced re-audit caught it).

## PR bodies on multi-issue PRs: one `Closes #<n>` line per completed issue

A single `Closes` on a multi-issue PR leaves the other issues open forever. 2026-07-12 lesson: PRs #1736/#1765 resolved six issues between them but auto-close-linked only one — the six stayed open and a later sweep burned a full batch re-verifying already-done work. Rules:

- Every COMPLETED issue gets its own `Closes #<n>` line. **Completed means every acceptance criterion in the issue is met** (or, if it lists none, the defect as described is fully gone — the PR body says what was verified). "Mostly done" is not completed.
- A PARTIALLY-completed issue is **closed and split** (D-358, reverses the 2026-07-12 remainder-comment rule): before the PR merges, file a remainder issue (scope shipped + the PR, scope left with file paths, acceptance criteria; inherit labels/priority), comment the cross-link on the original, then `Closes #<original>` from the PR body with a `remainder: #<new>` note. Never leave a half-done issue open under its stale description — an open issue must always describe work that actually needs doing, or the next reader re-diagnoses finished work.
- At merge, confirm the links actually closed the issues; close stragglers with a comment naming the PR, and verify each remainder issue is open and cross-linked.

## Closing keywords: the parser is negation-blind (applies to EVERY PR)

GitHub closes issue #N for any `close(s|d)` / `fix(es|ed)` / `resolve(s|d)` immediately preceding `#N` in a PR body or in a commit message that reaches `dev` — **even inside a sentence that negates it**. "Does not close #1919" closes #1919. This bit three separate times in the 2026-07-16 sweep, and it hides in commit messages because squash merges autofill the merge commit from COMMIT_MESSAGES.

- A closing keyword may appear **only** as an intentional standalone `Closes #<n>` line in a PR body.
- Everywhere else — commit messages, PR prose, issue comments — reference issues keyword-free: bare `#N`, `refs #N`, `part of #N`, `remainder in #N`. The conventional-commit form `fix(#N):` is parenthesized and safe.
- Never write a negated closing phrase ("doesn't fix #N", "does not resolve #N") — the negation does nothing; rewrite it ("leaves #N open", "refs #N").
- **Verify the close-set mechanically, never by reading prose:** before merging, `gh pr view <n> --json closingIssuesReferences` and compare against the intended set. Extra issue → hunt down the stray keyword and neutralize it; missing issue → add the `Closes` line.
- On a PR whose commits reference issues it must not close (partial fixes especially), squash-merge with an explicit `--subject`/`--body` containing only the intended `Closes` lines instead of the COMMIT_MESSAGES autofill.
- If a merge closed something it shouldn't have anyway: reopen it immediately with a comment — GitHub does not do it for you.

Related audit-workflow note: **auditors and rebind re-audits must diff against `origin/dev`** (`git fetch origin dev` first, cross-check against `gh pr view <n> --json files`) — worktree-local `dev` refs go stale as the merge train moves and produce phantom out-of-scope findings (five instances on 2026-07-12).

## Merge trains (multiple PRs queued to merge in sequence)

Investigated in #1671 after a 20-PR sweep burned 2–5 audit-agent pairs per PR on avoidable re-audits. The gate's hash recipe was not the problem (verified stable across no-op merges) — the waste was purely orchestration behavior. Four rules:

1. **Disposition every `github-advanced-security[bot]` PR comment before merging.** Immediately before the squash-merge of any PR — queued or standalone — list its GHAS review comments: `gh api repos/{owner}/{repo}/pulls/<n>/comments --jq '[.[] | select(.user.login=="github-advanced-security[bot]")]'`. These are inline review comments, not check-run failures — they don't fail a required status below the alert threshold, so a PR can go green and merge with them unread (#1896: PR #1890 carried two undispositioned CodeQL comments that only surfaced because the operator asked). Disposition each one the same way as a code-scanning alert (triage.md): fix in-PR, or dismiss the underlying alert with a reason (production code → fix + pinned test; tests/fixtures/dev scripts → dismiss with reason). Never merge past an undispositioned GHAS comment.
2. **Update-branch a PR exactly once: immediately before merging it.** Never update-branch a queued PR proactively after every sibling merge — per the rule above, `BEHIND` isn't costing you anything, and each extra update-branch is a full required-CI re-run for no reason (`strict: true` on `dev` means every one is expensive).
3. **Process the queue strictly in sequence:** merge PR A → update-branch PR B (now picks up A's merge) → merge B → update-branch PR C → merge C → ... Don't update-branch all queued PRs upfront in a batch.
4. **After any branch update, check before you re-dispatch.** Don't reflexively re-run the audit agents just because a branch update happened. Run `scripts/post-audit-comment.sh --check <pr-number>` first — it recomputes the current diff hash (same recipe below) and reports whether each posted marker is still current. Only dispatch fresh agents on a reported "stale"; a "current" result means the update-branch didn't change the effective diff and the existing markers still satisfy the gate.

## When the merge is refused but everything looks green (2026-07-19, PR #2016)

Symptom: every queryable surface says the PR is ready — all required contexts SUCCESS, GraphQL `statusCheckRollup.state` SUCCESS, `mergeable: MERGEABLE`, no review requirement, branch up to date — yet `gh pr merge` fails with the generic "the base branch policy prohibits the merge", `mergeStateStatus` stays `BLOCKED`, and armed auto-merge never fires.

**Diagnostic that actually names the blocker:** attempt the merge through REST, not GraphQL:

```bash
gh api -X PUT repos/{owner}/{repo}/pulls/<n>/merge -f merge_method=squash
```

The REST error message names the exact unmet requirement (e.g. `Required status check "RLS Snapshot Diff" is cancelled.`) — `gh pr merge` and every GraphQL field genericize it to BLOCKED. Reach for this the moment green-but-blocked appears; on #2016 it ended ~90 minutes of API archaeology in one call.

Known causes and remedies:

1. **A cancelled required check from the concurrency group's pending-run replacement.** Both shared-test-db holders use `cancel-in-progress: false`, so a new run never cancels the active database holder mid-reset or mid-staging. GitHub still keeps only one pending run per group: when a third run arrives, the older pending run is superseded. Its always-run receipt then fails closed instead of borrowing another revision's evidence. A cancelled required job can sit on the head SHA alongside (or instead of) a successful one, and `gh pr checks` / `statusCheckRollup` can mask it. Confirm with `gh api "repos/{owner}/{repo}/commits/<head-sha>/check-runs?filter=all&per_page=100" --jq '.check_runs[] | select(.conclusion=="cancelled") | .name'`; remedy is `gh run rerun <run-id>` on the superseded branch after the holder is available. Check for cancelled required runs after **every** update-branch, before trusting the rollup.
2. **The code-scanning "CodeQL" status check wedged in `queued` while its workflow already succeeded.** CodeQL is a de-facto required check via code-scanning merge protection even though it is absent from `required_status_checks` — a queued/wedged CodeQL check blocks the merge. Remedy: re-run the CodeQL workflow for the branch (`gh run rerun <codeql-run-id>`); the fresh SARIF upload resolves the check.

**Anti-remedy — do not close/reopen the PR to force re-evaluation.** Reopening fires a fresh `pull_request` run set, which the concurrency group may immediately cancel (recreating cause 1), and closing silently cancels any armed auto-merge. It made #2016 worse, not better.

## Running the agents (in parallel, concurrent with CI)

The two agents are independent — neither reads the other's output. Launch **both in a single message (two Agent calls)** immediately after `gh pr create`, so they run concurrently with each other **and** with CI. Rationale: `pnpm verify` is required before every push and is a superset of most required CI jobs, so a post-push CI failure is rare (mostly infra/e2e flake); overlapping agent time with CI time saves the wall-clock of a full serial pass on every PR, and the worst case (CI forces a fix-commit → re-run agents) is no worse than the old flow.

- `d091-reviewer` — D-091 anti-pattern coverage (correctness/security patterns).
- `pre-pr-reviewer` — slop sweep, tests-for-intent, surgical-changes discipline, and the other CLAUDE.md rules outside D-091.

**Pass the PR number into each agent's prompt.** The invoking agent always knows it (it just ran `gh pr create`) — include it explicitly so the agent can pass it to `post-audit-comment.sh`. This matters most when running from a git worktree: the script no longer infers the PR from cwd branch state, so an explicit, correct PR number is the only thing that prevents a marker landing on the wrong PR.

Each agent self-posts its hash-bound marker comment and returns its full report to you.

If either agent reports findings, or CI fails: fix, push, let CI go green, then **re-run both agents in parallel** — the diff changed, so both markers are stale. Fresh comments embed the new hash; stale ones are ignored by the check.

### Re-triggering the gate after the agents post

Comments do **not** fire `pull_request` events, so the gate run that failed at PR-open (before any marker existed) stays red until re-run. After **both** agents report success, re-run it once:

```bash
gh run rerun "$(gh run list --workflow pr-audit-section-check.yml \
  --branch "$(git branch --show-current)" --limit 1 --json databaseId --jq '.[0].databaseId')"
```

(In the old flow, pre-pr-reviewer's PR-body edit re-triggered the check via the `edited` event; both the body edit and the `edited` trigger are retired.)

### Local mode (optional shift-left)

Both agents support a **local (pre-PR) review**: they produce and return the full report without posting anything. Use it on high-risk diffs (the Opus-trigger list below) to catch BLOCKERs before the push/CI/PR cycle. A PR-mode run is still required once the PR exists — local mode never satisfies the gate.

## Model selection

Default is the stable `sonnet` tier for both agents. The `opus` tier overrides it on the FIRST audit run, **split by trigger type** (D-317). Codex resolves both tiers through the compatibility mapping in `AGENTS.md`; other runtimes preserve the same GitHub-facing tier names:

**Risk triggers → `opus` for BOTH agents.** On these diffs both reviewers' judgment-heavy checks (d091's blast radius, pre-pr's tests-for-intent and honesty-about-uncertainty) earn the stronger profile — the agents are the only review bench, so don't thin it where the risk lives:

- Diff includes a SQL migration (new tables, RLS policies, grants, column add/drop).
- Diff adds a net-new API route under `apps/*/src/app/api/`, a new Inngest function, or a cron handler.
- Diff includes webhook signature verification, idempotency rows, or state-machine transitions (`progressTo`, `transitionTo`, etc.).
- Diff adds a new service-role code path (page or route using the service-role client).

**Size-only trigger → `opus` for d091-reviewer only** (pre-pr stays `sonnet` — its checks don't scale with diff size the way blast-radius tracking does):

- Diff ≥ 20 files OR ≥ 1000 net-added lines, with no risk trigger hit. (Raised from D-147's 10/500 for Sonnet 5.)

Re-runs after fix-commits use the `sonnet` tier for both, even if the original first-run used `opus` — re-runs check known patterns, not new surface area. Exception: if the fix-commit itself introduced a risk trigger (rare), apply the rules above again. Use `fable` only when the operator explicitly requests deepest review or when capable reviewers disagree on a security-critical or architectural finding.

## Exemptions

The check is required to merge. **You cannot bypass it.** Two exemptions:

- **Dependabot PRs** — version bumps with no code logic.
- **Doc-only PRs** — every changed file matches `*.md`, `docs/**`, or `specs/**`. The audit check short-circuits to success, and the heavy workflows skip too: `e2e`/CodeQL don't trigger at all, and the required `deploy.yml` jobs + `Guards & Build` skip via a `detect-changes` gate (skipped required jobs report as passing). Don't run the audit agents on doc-only PRs — merge once the (fast) checks settle. A single non-doc file in the diff disqualifies the PR from the exemption.

## Hard rules

- Don't run the audit agents in PR mode before the PR exists — the posting script aborts with an error when `gh pr view` returns empty, which is correct. (Local mode is the sanctioned pre-PR path; it posts nothing.)
- Don't manually post the `<!-- d091-audit:v1 -->` / `<!-- prepr-audit:v1 -->` marker comments — let the agents do it via the script.
- Don't merge a PR with failing or pending checks.
- Don't bypass branch protection, force-push to `dev`/`main`/`release/*`, merge into `main`, or open/merge `release/*` PRs.
