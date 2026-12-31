# PR audit workflow — hash-bound marker mechanics

CLAUDE.md ("Git, commits, pushes, and PRs") carries the ordered workflow and the model-selection rule. This runbook is the detail on *how the audit gate works* — read it when a PR is blocked on `audit_marker_gate` or you're unsure whether a change stales an existing audit.

ATC moved from GitLab to GitHub in 2026-12 (D-411). The gate's rules did not change; what fetches the comments and what publishes them did. `ci/github/` holds those pieces, and `docs/cicd/github-actions-port.md` lists every difference.

## The gate

`audit_marker_gate` is a job of the Verify workflow and runs on every pull request (`ci/github/verify-audit-markers.sh`, which fetches the PR's comments and hands them to the same checker GitLab used, `ci/gitlab/check-audit-notes.mjs`). It refuses to pass unless the PR's comments contain every marker line it requires, bound to the exact current diff and head. `ci/github/required-audits.sh` decides which: `prepr-audit:v1` alone on a doc-only PR, the two below on any other, plus `defect-audit:v1` on a PR that hits a risk trigger ("Defect review"):

- `<!-- d091-audit:v1 diff:<sha256> head:<head-sha> must-fix:<N> -->`
- `<!-- prepr-audit:v1 diff:<sha256> head:<head-sha> must-fix:<N> -->`

**A current marker is not a pass (#631).** The gate also fails while any must-fix finding in **any** current marker comment is open, and a later clean re-post at the same revision does not outvote an earlier blocking one. A finding is closed in one of two ways:

- **Fixed:** commit the fix. The new head stales the comment, and the re-audit no longer lists the finding.
- **Dismissed with a reason:**

  ```bash
  scripts/post-audit-comment.sh --dismiss "$PR_URL" <marker-comment-id> <finding-number> "pre-existing: <why>, tracked in #N"
  scripts/post-audit-comment.sh --dismiss "$PR_URL" <marker-comment-id> <finding-number> "false positive: <why>"
  ```

  `<finding-number>` is the finding's position among that comment's 🚨 lines, counting from 1. The script refuses a comment that is not bound to the PR's current revision, and refuses a number past the comment's count. It posts `<!-- audit-dismiss:v1 note:<id> finding:<k> -->` followed by one `Reason:` line, which the gate reads. The gate accepts only those two forms, each with 10 or more non-space characters after the prefix. A `pre-existing` reason must name its tracking issue. A finding that is merely inconvenient does not qualify. **List every dismissal for the operator when you report the merge.** The author of the flagged change is the one dismissing, and that list is how the operator sees it.

**Never edit or delete an audit or dismissal comment.** The gate fails while ANY audit or dismissal comment on the PR has been edited (`updated_at` ≠ `created_at`), including one whose marker was edited onto another revision. Deleting a comment leaves no trace that the comments API can show. An edit cannot be undone, and a fresh comment does not clear it, so an edited audit comment blocks the PR until the operator decides what to do. 

`N` is never typed by an auditor. The posting script derives it from the report: it needs exactly one standalone `**Status**: clean …` or `**Status**: N must-fix` line, and it refuses to post when that number disagrees with the count of `- 🚨` lines. The gate repeats the cross-check against the posted comment body. Only 🚨 (BLOCKER) findings are must-fix; ⚠️ and ℹ️ are advisory.

**Only comments from accounts with write access count (D-411).** The repository is public, so anyone can comment on a pull request. `ci/github/pr-notes.sh` keeps a comment only when GitHub reports its `author_association` as `OWNER` or `COLLABORATOR` (on a user-owned repository, exactly the accounts that can push; `MEMBER` is left out because organization membership can be read-only), and drops the rest before the checker sees them: a visitor can neither post a marker nor dismiss a finding (`ci/github/test-github-port.mjs` holds both cases). Every marker and dismissal is therefore posted through the `John-ATC` login — check `gh api user --jq .login` first. The operator and the agents still share that one account, so the filter separates the project from outsiders, not the operator from the agents. Adding a collaborator widens who can post markers: revisit this rule before doing so.

The hash is `ci/gitlab/audit-diff-hash.sh`: a raw binary, full-index Git diff from the PR's diff base to its head. The diff base is the merge base of the head with the target branch's current tip, computed in `ci/github/env.sh` and again by the publisher, so `dev` moving ahead does not change the hash until the branch is updated — the same recipe for the producer and the gate, single-sourced in that script. Timestamps are irrelevant; only the exact diff+head match counts. Bot-authored application and CI changes require both audits; author names confer no exemption.

**Docs-only exemption (partial).** A doc-only PR still requires the `prepr-audit:v1` marker — run `pre-pr-reviewer` — and does not require `d091-audit:v1`. A PR counts as doc-only when every changed path ends in `.md`, or sits under `docs/`/`specs/` with a document extension, and none is product content (`apps/main/content/help/**`) or agent instructions (`.claude/**`, `.agents/**`, `.codex/**`). Unknown and extensionless files under `docs/` count as code. So on a doc-only PR run `pre-pr-reviewer` alone; a single non-doc file disqualifies the PR from the exemption and both agents are required.

## Posting markers

Each auditor writes its report to a file and posts only its own completed audit, passing the explicit full HTTPS PR URL:

```bash
scripts/post-audit-comment.sh "$PR_URL" d091-audit:v1 "$REPORT_FILE"
scripts/post-audit-comment.sh "$PR_URL" prepr-audit:v1 "$REPORT_FILE"
```

`$PR_URL` is `https://github.com/John-ATC/atc/pull/<number>`. The script sends a GitHub URL to `ci/github/post-audit-comment.sh`, which uses the session's `gh` login (it must be `John-ATC`) and targets only the URL's repository; the gate job reads comments with the workflow's read-only token. The posting path requires a **clean checkout of the PR source branch at its exact head** — it refuses to post from a dirty tree, a different branch, or a stale head, which is what prevents a marker landing on the wrong PR from a mis-aimed worktree. Pass the PR URL into each agent's prompt explicitly; never post a marker manually or manufacture one from GitLab merge-request history.

The comments are **summaries** (scope, finding one-liners, standalone `Status` line) — proof-of-run plus an at-a-glance digest. Full findings are returned by each agent to the invoking session, which acts on them. There is no PR-description `## Audit` block — nothing writes one, and nothing gates on it.

## What stales an audit (and what doesn't)

- **Any changed source head or diff invalidates every audit** (both required ones, and `defect-reviewer`'s on a PR that hits a risk trigger or where it has already run) — including a rebase or merge-from-dev whose effective diff is unchanged, because the markers bind the head SHA. Re-run both agents after any new commit on the branch.
- **Check before you re-dispatch:** `scripts/post-audit-comment.sh --check "$PR_URL"` runs the gate's own check against the PR's current revision without posting. It prints the required markers that are missing, meaning absent or bound to an older revision, plus every open must-fix finding, or else a pass line. Dispatch fresh agents only when a marker is missing. An open must-fix finding is cleared by a fix commit, which needs a new round anyway, or by `--dismiss`, never by re-running the agents at the same head. `--check` takes its required list from the same script as the gate (`ci/github/required-audits.sh`), so it applies the doc-only exemption and the risk-trigger rule exactly as the gate does (#615, #630, #767).
- **Re-runs after small fix-commits are "rebind re-audits":** the agents re-review the delta since their last audit, sanity-check it against the full PR, apply the no-repeat rule in "Review rounds", and re-post. Use the `sonnet` tier for re-runs (see Model selection).

## Operator-protected paths (#632)

`.gitlab/CODEOWNERS` lists the files that always need the operator, whatever the risk tier says:

- the env schemas and `.env.example` files (the §28.22 `NEXT_PUBLIC_*` discipline);
- `scripts/staging-fixups.sql`;
- the secret-rotation and Stripe price runbooks;
- the list itself, the checker, and the gate scripts that enforce it: `ci/github/verify-audit-markers.sh`, the comment-author filter `ci/github/pr-notes.sh`, the publisher `ci/github/post-audit-comment.sh`, `ci/github/required-audits.sh` (which names the audits a PR needs, and runs from the PR's own head), and `ci/gitlab/verify-audit-markers.sh`, which the GitHub gate still takes its document classifier from;
- two inputs the gate trusts: `scripts/post-audit-comment.sh` (routes a publish to the publisher) and `ci/github/classify.mjs` (decides which jobs run). The other inputs (`ci/github/env.sh`, `ci/github/before.sh`, `ci/gitlab/audit-diff-hash.sh`, `ci/gitlab/check-audit-notes.mjs`) were left off on purpose to keep the list short (#679).

The list stays at `.gitlab/CODEOWNERS`, a path GitHub does not read, on purpose: the operator and the agents share one account, so a code-owner review could never be an independent approval. Enforcement is `ci/gitlab/check-protected-paths.sh`, which `audit_marker_gate` runs on every PR.

- **When the gate fails.** A PR that changes a listed path fails until a commit on its branch carries `Operator-Approved-Path: <path> <blob sha at head>`, or `<path> deleted`. The gate's error prints the exact line to add.
  - The trailer approves **that content**. Any later edit to the file needs a fresh approval, so add the trailer as the last step, in its own commit.
  - Add it **only after the operator has approved that content in the conversation**, and say so in the PR description.
  - It is a forcing step and an audit trail, not a lock: an agent can type it.
- **Which list counts.** Both the base and the head versions of the list count, so a PR cannot unprotect a path in the same change that edits it.
- **Entries.** Every entry must be an exact `/path/to/file`. Each list is checked against its own side, so an entry in the head list must exist at head. A deletion or rename of a protected file must therefore drop or update its entry in the same PR. Any of these fails the gate rather than protecting nothing:
  - a glob, a directory, or a typo;
  - a range with no list at all;
  - a second list at `CODEOWNERS` or `docs/CODEOWNERS`.

  The checker does not reject a `.github/CODEOWNERS`. Do not add one: GitHub would read it and request reviews from it, but the gate would not, so it would look like protection and protect nothing.
- **Which checker runs.** The **base** revision's `check-protected-paths.sh` judges each PR, so a mistaken edit to the checker cannot approve itself. Only the PR that introduced the checker used its own copy. As a consequence, a checker change and the first list entry that depends on it cannot land in the same PR, because the old checker would reject the new entry.
- **Residual.** A branch can still bypass the check through its own `.github/workflows/verify.yaml` or its own `ci/github/verify-audit-markers.sh`, which runs the checker and decides whether its result counts: a pull request's workflow is the one in the pull request. That residual comes with same-repository CI (D-409, which corrects D-408). Nobody but `John-ATC` can merge, so a fork cannot use it.

## Defect review (#633)

`d091-reviewer` checks named anti-patterns and `pre-pr-reviewer` checks conventions. `defect-reviewer` asks the open question:

- Does the change do what its PR description and linked issues say?
- Is the root cause fixed?
- Does every consumer still work, including environments other than the author's (the hosted CI runners, Vercel's hosted build, production config)?

It runs in two passes. It hunts for candidates first, then tries to disprove each one, reproducing it in a scratch copy where a cheap command or targeted test can settle it. Only confirmed findings are reported, each with file:line. A defect the PR did not introduce is labelled pre-existing and is not must-fix.

- **When:** on every PR that hits a risk trigger (see "Model selection"), alongside the other two, at the `opus` tier.
- **What it posts:** a `defect-audit:v1` marker. Its 🚨 findings count like any other auditor's: fix or dismiss.
- **When the gate requires it (#767).** `audit_marker_gate` runs `ci/github/risk-triggers.mjs` on the PR's diff and requires a current `defect-audit:v1` marker whenever it reports a trigger. The job log prints each trigger hit with the first file that hit it, then `risk-triggers: hit` or `risk-triggers: none`.
  - The script errs towards asking: it matches text and file names, so a hit is not proof of a risky change, and a change it cannot read counts as a trigger. A false hit costs one review; there is no waiver.
  - A change to the list itself, or to `ci/github/required-audits.sh`, is a trigger, so loosening it gets the defect review before it can judge later PRs.
  - The **base** revision's copy of the script judges each PR, so a PR cannot loosen the list that judges it. Only the PR that introduced the script used its own copy. `ci/github/required-audits.sh`, which runs that copy and names the required audits, runs from the PR's head and is operator-protected instead.
  - **Once any `defect-audit:v1` comment exists on the PR, the gate requires one at every later head**, rebases included, whether or not that head still hits a trigger. Otherwise a new commit would silently drop its open blockers instead of carrying them forward.
- **Markers count only on a comment's first line**, where the publisher writes them. The publisher also refuses a report containing a marker-shaped line, so a report that quotes another auditor's marker can never stand in for that audit.
- **Residual: deletion.** Deleting every `defect-audit:v1` comment on a PR removes the requirement along with its blockers, and the comments API shows no trace of it. The "never edit or delete an audit comment" rule is the only guard.
- **Why a third agent rather than a section of an existing one.** This is partly measured and partly judgment. The measurement is the 2026-11-17 blind replay of `scripts/reviewer-cases.json`. The judgment is needed because the defect reviewer ran on opus and the others on sonnet, so the replay cannot separate the profile from the model tier. No opus d091, and no defect section inside d091, was scored.
  - It reported all three historical escapes as must-fix and reproduced each one.
  - On the same cases, `d091-reviewer` blocked two of three (rating the third a warning), and `pre-pr-reviewer` blocked one, rated one a warning and missed one.
  - Cost per run: about 125k tokens and 4.7 minutes, against about 60k tokens and 1 minute for each sonnet reviewer. Limiting it to risk-trigger PRs keeps that cost where the risk is.
  - The judgment part: a section inside `d091-reviewer` would run in a context framed by its pattern list. The escapes it did catch (B, C) it reached through blast-radius reasoning, not a listed pattern, and it rated the sibling-caller defect (A) only a warning.

## Acceptance gate (#770)

`acceptance_gate` fails unless the PR's `## Issues` section has one line for every acceptance criterion of each issue it references. The forms are in `.github/pull_request_template.md`; the rules are in `docs/cicd/github-actions-port.md`, stage 6. It checks that each criterion is accounted for, not that the evidence is true: `acceptance-verifier` still does that. After editing the description, re-run the job as in "Re-triggering the gate", with the name `acceptance_gate`. Before merging, check that the description has not changed since the job passed.

## Acceptance check before closing an issue (#633)

Before closing any issue a PR addresses, sweep or not, dispatch `acceptance-verifier` with the issue bodies, the PR and the claimed evidence. It must be a fresh agent, never the one that did the work.

- **What it does:** it re-runs cheap claims (read-only commands, targeted tests). For every new test cited as evidence, it reverts the production change in a scratch copy and reports whether the test turns red.
- **Closing:** close only on its `met` verdicts, and cite its evidence in the closing comment. `partial` means close and split, per CLAUDE.md.

## Defect escapes (#636)

- **Tracing.** A bug issue that traces to a merged change carries two line-anchored lines, in its body or a comment. The last occurrence wins:

  ```
  Introduced-by: #<pull request number>    (or: !<iid> for a GitLab-era merge request, or: none)
  Should-have-caught: pipeline | d091-reviewer | pre-pr-reviewer | defect-reviewer | acceptance-verifier | none
  ```

- **Not ported yet (#668).** `scripts/review-metrics.sh` and `scripts/review-rounds.sh` still read GitLab. Until #668 lands they report GitLab-era history only; count a GitHub PR's rounds by hand from its marker comments.
- **Reporting.** `scripts/review-metrics.sh --since <date> [--until <date>]` reports:
  - the merges into `dev` in that window;
  - the traced escapes;
  - the count per check that should have caught them;
  - bug issues still untraced.

  It exits 1 on a malformed trace line instead of guessing.
- **Scoring the reviewers.** `scripts/reviewer-cases.json` holds escapes replayed against the reviewers, each with its commit range, expected finding and issue. Whenever a reviewer's profile or model tier changes, re-run each reviewer in **local mode, blind**: the code at the case's head plus the PR intent only, with no later history, issues or PRs. Append a dated `scores` entry with the results and cost. Add a case for every traced escape that a review could have caught (`docs/runbooks/incident-response.md`).

## Review rounds (#637)

A **round** is one audit of the PR's diff: both required reviewers at one head. A fix commit changes the diff and starts a new round. A re-audit forced only by a rebase onto `dev`, with no new commit of the PR's own, is recorded (it is a new head) but does not count as a round.

- **Cap: three rounds.** If round 3 still reports must-fix findings, stop. Do not launch a fourth automatic round. Report to the operator with the open findings, one line each with file:line, and with what was tried. The operator decides whether to fix, dismiss or split. A round forced only by a rebase, with no new commit of the PR's own, does not count toward the cap, but it is still recorded.
- **Batch every fix into one push per round.** Wait for both reviewers and the workflow run before fixing, as in `CLAUDE.md` step 5.
- **No repeats.** On a re-run, each reviewer reads its own earlier comments and every `audit-dismiss:v1` comment on the PR. A dismissed finding is never re-raised unless the code it points at changed. A must-fix finding that is still unfixed and undismissed is carried forward as a single 🚨 line marked `(carried from round N)`, so the gate still counts it. Advisory findings already posted are not repeated.
- **One finding per defect class.** When the same defect appears in several places, it is one finding that names every instance (`a.ts:12, b.ts:40, c.ts:7`), so the fix covers the whole class at once. It counts as one must-fix.
- **Counting.** `scripts/review-rounds.sh "$PR_URL"` prints `rounds`, the number of distinct audited diffs, and `heads`, the number of distinct audited heads. A fix commit changes the diff and so adds a round. A rebase that leaves the effective diff unchanged adds only a head, so `heads - rounds` is roughly the rebase-only re-audits. A rebase over files that a sibling merge also touched does change the diff, so it counts as a round here even though the cap ignores it. The script works on merged PRs too, so rounds can be tallied per PR over a date range.

## Re-triggering the gate after the agents post

Comments do **not** trigger workflows, so an `audit_marker_gate` job that ran before the markers existed, or before a dismissal was posted, stays red until it is re-run. If it is red because of an open must-fix finding, a re-run alone does nothing. Fix or dismiss the finding first. After the agents post, re-run that one job:

```bash
gh pr checks <number>                                                # find the Verify run
gh api "repos/John-ATC/atc/actions/runs/<run-id>/jobs?per_page=50" --jq '.jobs[] | select(.name=="audit_marker_gate") | .id'
gh api -X POST "repos/John-ATC/atc/actions/jobs/<job-id>/rerun"
```

Re-running the job also re-runs `verify`, the job that depends on it and the one required status check. (Expect to re-run it: the gate job starts at once and finishes in under a minute, before any agent has posted.)

**What runs on a pull request.** The `classify` job (`ci/github/classify.mjs`) sorts the changed paths with the same allowlists GitLab used, read from `.gitlab-ci.yml` (`.code_change_rules`, D-397). The heavy jobs run only when the diff touches a code path. `unit_tests` also runs, on a rule of its own, for a change under `.claude/**`, `.codex/**` or `.agents/**`, because tests read `.claude/agents` and `.claude/hooks`. Those three globs are **not** in the shared code list, so a PR that touches only the agent trees runs `unit_tests` and no other heavy job: keeping them out of the shared list narrows what runs (the other heavy jobs stop), it does not add coverage. Those trees remain code for the audit markers, so both markers stay required. `secret_scan`, `audit_marker_gate`, `acceptance_gate` and `classification_guard` always run, and `memory_guard` runs when the MEMORY files change. A skipped job counts as passed in `verify`; a failed or cancelled one does not, and if `classify` itself fails every job runs. On a push to `dev` or a release branch everything runs.

## The reviewed-contract trap (most common PR failure)

`.gitlab-ci.yml`, every `ci/gitlab/*` helper, and a set of guard scripts are **byte-pinned by SHA-256** in `ci/gitlab/pipeline-contract.json`, enforced by `gitlab_migration_validation` (`ruby ci/gitlab/verify.rb` → "helper X differs from its reviewed executable contract"). If your diff touches any pinned file:

1. `ruby ci/gitlab/refresh-contract.rb --accept-reviewed-contract`
2. Confirm the contract diff is exactly your files' hash rows — nothing else.
3. `ruby ci/gitlab/verify.rb` must print OK.
4. Commit the contract change together with (or immediately after) the edit, on the same branch.
5. **A job's script lives in two files until #667.** `.github/workflows/verify.yaml` was generated from `.gitlab-ci.yml`, and nothing regenerates it. Change a job in one and you must make the same change in the other by hand, in the same PR.
6. **If a workflow file or a composite action (`.github/actions/**/action.yml` or `action.yaml`) changed,** run `actionlint` and `node scripts/check-action-runtimes.mjs` before pushing. New workflow files use the `.yaml` extension: `ci/gitlab/verify.rb` fails on any `*.yml` in `.github/workflows/`; the seventeen pre-2026-10 files it pins live in `ci/legacy-github-workflows/`.

Related fixture trap: `ci/gitlab/test-comparison-base.mjs` replays the default `before_script` in a throwaway repo and stubs a whitelist of scripts — a new `before_script` entry must be added to that whitelist (stub or copy) or `unit_tests` and `gitlab_migration_validation` fail with "No such file or directory".

## Issue closes on multi-issue PRs: manual, with evidence

**Never write a closing keyword.** On GitHub `Closes #N`, `Fixes #N` or `Resolves #N` in a PR description or a commit message closes the issue the moment the PR merges, before anyone has checked its acceptance criteria. The parser is also negation-blind ("does not close #N" closes #N) and reads the squash commit's autofilled message. `acceptance_gate` and `pre-pr-reviewer` refuse any closing keyword. Consequences:

- Reference issues keyword-free (`refs #N`, `part of #N`).
- After the squash-merge, close each COMPLETED issue yourself: verify every acceptance criterion against the merged diff, post an evidence comment (merge commit SHA + file:line or test names), then close. **Completed means every criterion met** — "mostly done" is not completed.
- A PARTIALLY-completed issue is **closed and split** (D-358): before the PR merges, file a remainder issue (scope shipped + the PR, scope left with file paths, acceptance criteria; inherit labels/priority), cross-link both ways, then close the original with the evidence comment and a `remainder: #<new>` comment.
- At merge, reconcile the intended close-set mechanically (`gh issue view <n> --json state` per issue) — never trust prose. If a keyword slipped through and closed an issue early, reopen it and say why.

## Merge queues (multiple PRs queued in sequence)

**A PR may merge while behind `dev` (D-415, 2026-12-09).** Branch protection on `dev` requires the `verify` check but no longer requires an up-to-date branch (the #634 rule; on GitLab, the semi-linear merge method). The operator turned it off so that several sessions can merge without each merge forcing every other open PR through an update and a re-audit. The cost: two PRs that each passed can land a combination nobody tested, and only the Verify run on `dev` will show it. That run is now the one safeguard, so rule 2 is not optional. It stays off by operator decision of 2026-12-10 (D-424): instead, a release branch can only be created from a `dev` commit whose Verify run succeeded (`.github/workflows/release.yaml`).

1. **Update a PR only when it must be** (`gh pr update-branch <number> --rebase`): it has a merge conflict, or `dev` has gained a change to a file the PR touches since the PR's base (`git diff --name-only <merge-base>..origin/dev` against the PR's file list; see rule 3). Otherwise merge it as it is. When an update is needed, do it once, immediately before merging. Every update is a full workflow re-run AND stales every audit marker, because the head changes. A re-audit forced only by an update is a new round, but it does not count toward the three-round cap ("Review rounds").
2. **Process your own queue in sequence:** merge A → **read the Verify run on `dev` for A's merge commit and wait for it to finish** → merge B (after an update and re-audit only if rule 1 requires one) → ... **Before any merge, read the latest finished Verify run on `dev`, whoever's merge started it. If it is red, stop merging.** Find the cause, fix it on its own PR (or file an issue if it is a pre-existing flake, and say so), and only then continue the queue. A green PR run tested the branch; only the push run tests what `dev` actually became. Find it with `gh run list --branch dev --commit <merge-sha>`.
   **When no session is watching (#769).** `.github/workflows/dev-head-watch.yaml` reads `dev`'s head every hour. If the head's newest Verify or Integration run is red, or the head has no Integration run 2 hours after its commit (#775), it opens the issue `The default branch is red` (label `default-branch-red`), comments on it each hour that stays so, and fails its own run. If the head has no Verify run 15 minutes after its commit, it starts one. Whoever starts the next session acts on it: check with `gh issue list --label default-branch-red --state open` before merging anything, and treat an open issue as a red `dev` under this rule. The issue holds only the commit and links to the runs; the cause of a red run is in its log. Do not close it by hand: the watch closes it once Verify and Integration have both passed on `dev`'s head. While it is open, the PR that fixes `dev` is the one merge allowed. If the only problem is a missing Integration run, merge one PR that is ready: its push starts Integration on the new head. If none is ready, tell the operator.
3. **Same-file sibling overlap legitimately re-audits** — a sibling merge touching this PR's files genuinely changes its diff content; that re-audit once caught a reintroduced bug (#1671 finding 2).
4. **PRs that touch contract-pinned files conflict with each other on `ci/gitlab/pipeline-contract.json`** — run them serially, never in parallel branches.

## Model selection

Default is the stable `sonnet` tier for both agents. The `opus` tier overrides it on the FIRST audit run, **split by trigger type** (D-317). Codex resolves both tiers through the compatibility mapping in `AGENTS.md`; other runtimes preserve the same tier names:

**Risk triggers → `opus` for BOTH agents, plus `defect-reviewer` (see "Defect review").** On these diffs both reviewers' judgment-heavy checks (d091's blast radius, pre-pr's tests-for-intent and honesty-about-uncertainty) earn the stronger profile — the agents are the only review bench, so don't thin it where the risk lives:

The list is `TRIGGERS` in `ci/github/risk-triggers.mjs`, the same list the gate enforces ("Defect review"). Print it with `node ci/github/risk-triggers.mjs --list`, and check a branch before opening its PR with `node ci/github/risk-triggers.mjs "$(git merge-base origin/dev HEAD)" "$(git rev-parse HEAD)"`. In short: a SQL file, a new API route, a new Inngest function or cron handler, any file that checks a signature, a signed token or a shared secret (webhook files, the auth libraries, the cron handlers, the group-invite routes, the RAG app's routes, the proxy), any file that grants access on an unsigned link token (the `[token]` pages and routes, the public-token resolver), idempotency or state-machine code, the database client files or a new client that bypasses row-level security, a change to the list itself or to `ci/github/required-audits.sh`, or a change the script cannot read. This sentence is a summary; the list in the script is what the gate applies.

**Size-only trigger → `opus` for d091-reviewer only** (pre-pr stays `sonnet` — its checks don't scale with diff size the way blast-radius tracking does):

- Diff ≥ 20 files OR ≥ 1000 net-added lines, with no risk trigger hit.

Re-runs after fix-commits use the `sonnet` tier for every reviewer, `defect-reviewer` included, even if the original first-run used `opus` — re-runs check known patterns, not new surface area. Exception: if the fix-commit itself introduced a risk trigger (rare), apply the rules above again. Use `fable` only when the operator explicitly requests deepest review or when capable reviewers disagree on a security-critical or architectural finding.

### Local mode (optional shift-left)

Both agents support a **local (pre-PR) review**: they produce and return the full report without posting anything. Use it on high-risk diffs (the Opus-trigger list above) to catch BLOCKERs before the push/workflow run/PR cycle. A PR-mode run is still required once the PR exists — local mode never satisfies the gate.

## Hard rules

- Don't run the audit agents in PR mode before the PR exists — the posting script requires the explicit PR URL and a clean checkout at its head (local mode is the sanctioned pre-PR path; it posts nothing).
- Don't manually post the `<!-- d091-audit:v1 -->` / `<!-- prepr-audit:v1 -->` marker comments — let the agents do it via the script. Dismissals go through `--dismiss` only, never a hand-typed `audit-dismiss:v1` comment.
- Don't start a fourth review round; report to the operator instead (see "Review rounds").
- Don't edit or delete an audit or dismissal comment.
- Don't merge a PR with a failing or pending workflow run.
- Don't bypass protected-branch rules, force-push to `dev`/`main`/`release/*`, merge into `main`, or open/merge `release/*` PRs.

-----

## Historical: the first GitHub era (before 2026-10) and the GitLab era (2026-10 to 2026-12)

> The GitHub account `jharvieux` was suspended ~2026-09-30 and the repo moved to GitLab, then to `John-ATC/atc` on GitHub in 2026-12 (D-411). The bullets below describe the first GitHub setup: `pr-audit-section-check` no longer exists, and neither those PR numbers nor GitLab's `!N` merge-request numbers are PR numbers in `John-ATC/atc`. Kept for interpreting archived history and MEMORY entries only.
>
> GitLab era: merge requests, `glab`, markers posted as MR notes with no author filter (the project was private with one member), the gate in `ci/gitlab/verify-audit-markers.sh`, job retry through `glab api -X POST projects/:id/jobs/<id>/retry`, and a 50-pattern cap on `changes: paths:` that made an over-long `.gitlab-ci.yml` rule set fail with zero jobs (D-397). `.gitlab-ci.yml` still describes that pipeline.

- The `pr-audit-section-check` workflow gated merges on `<!-- d091-audit:v1 diff:<hash> -->` markers (hash-only — no head binding; `update-branch` without a diff change did NOT stale an audit, unlike GitLab). Posting went through `scripts/post-audit-comment.sh` with the PR number, a marker prefix and a report file, against the GitHub files API; `--check <pr-number>` reported marker freshness.
- GitHub's closing-keyword parser was negation-blind ("does not close #N" closed #N) and read squash-commit autofill — the source of the keyword-free referencing rule above. GitLab's disabled autoclose makes the trap inert, but the referencing rule stands.
- Merge trains: `gh pr update-branch` exactly once before merge; `BEHIND` was harmless (files-API diff pinned to the old merge-base); GHAS bot PR comments had to be dispositioned before every merge (`gh api repos/{o}/{r}/pulls/<n>/comments`).
- Green-but-blocked merges were diagnosed with REST (`gh api -X PUT .../pulls/<n>/merge`), which named the exact unmet requirement — typical causes were a cancelled required check from a superseded concurrency-group run (`gh run rerun`) or a wedged queued CodeQL status.
- Exemptions were Dependabot PRs and doc-only PRs; `e2e`/CodeQL skipped via a `detect-changes` gate.
