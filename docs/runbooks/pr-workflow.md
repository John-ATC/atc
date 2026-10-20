# MR audit workflow — hash-bound marker mechanics

CLAUDE.md ("Git, commits, pushes, and MRs") carries the ordered workflow and the model-selection rule. This runbook is the detail on *how the audit gate works* — read it when an MR is blocked on `audit_marker_gate` or you're unsure whether a change stales an existing audit.

## The gate

`audit_marker_gate` runs in every MR pipeline (`ci/gitlab/verify-audit-markers.sh`). It refuses to pass unless the MR's notes contain BOTH marker lines bound to the exact current diff and head:

- `<!-- d091-audit:v1 diff:<sha256> head:<head-sha> -->`
- `<!-- prepr-audit:v1 diff:<sha256> head:<head-sha> -->`

The hash is `ci/gitlab/audit-diff-hash.sh`: a raw binary, full-index Git diff from the MR diff base to its source head — the same recipe for the producer and the gate, single-sourced in that script. Timestamps are irrelevant; only the exact diff+head match counts. Bot-authored application and CI changes require both audits; author names confer no exemption.

**Docs-only exemption (partial).** A doc-only MR still requires the `prepr-audit:v1` marker — run `pre-pr-reviewer` — and does not require `d091-audit:v1`. An MR counts as doc-only when every changed path ends in `.md`, or sits under `docs/`/`specs/` with a document extension, and none is product content (`apps/main/content/help/**`) or agent instructions (`.claude/**`, `.agents/**`, `.codex/**`). Unknown and extensionless files under `docs/` count as code. So on a doc-only MR run `pre-pr-reviewer` alone; a single non-doc file disqualifies the MR from the exemption and both agents are required.

## Posting markers

Each auditor writes its report to a file and posts only its own completed audit, passing the explicit full HTTPS MR URL:

```bash
scripts/post-audit-comment.sh --gitlab "$MR_URL" d091-audit:v1 "$REPORT_FILE"
scripts/post-audit-comment.sh --gitlab "$MR_URL" prepr-audit:v1 "$REPORT_FILE"
```

The script uses the operator's existing authenticated `glab` session, targeting only the URL's host and project (`CI_JOB_TOKEN` is used only by the read-only CI gate). The posting path requires a **clean checkout of the MR source branch at its exact head** — it refuses to post from a dirty tree, a different branch, or a stale head, which is what prevents a marker landing on the wrong MR from a mis-aimed worktree. Pass the MR URL into each agent's prompt explicitly; never post a marker manually or manufacture one from imported GitHub PR history.

The notes are **summaries** (scope, finding one-liners, standalone `Status` line) — proof-of-run plus an at-a-glance digest. Full findings are returned by each agent to the invoking session, which acts on them. There is no MR-description `## Audit` block — nothing writes one, and nothing gates on it.

## What stales an audit (and what doesn't)

- **Any changed source head or diff invalidates BOTH audits** — including a rebase or merge-from-dev whose effective diff is unchanged (the GitLab markers bind the head SHA, unlike the old GitHub hash-only markers). Re-run both agents after any new commit on the branch.
- **Check before you re-dispatch:** `scripts/post-audit-comment.sh --gitlab --check "$MR_URL"` recomputes the current hash and reports current/stale/missing per marker without posting. Only dispatch fresh agents on a reported stale/missing.
- **Re-runs after small fix-commits are "rebind re-audits":** the agents re-review the delta since their last clean audit, sanity-check it against the full MR, and re-post. Use the `sonnet` tier for re-runs (see Model selection).

## Re-triggering the gate after the agents post

Notes do **not** trigger pipelines, so an `audit_marker_gate` job that ran before the markers existed stays red until retried. After both agents post, retry that one job for the same pipeline:

```bash
glab api "projects/:id/pipelines/<pipeline-id>/jobs?per_page=50"   # find audit_marker_gate's job id
glab api -X POST "projects/:id/jobs/<job-id>/retry"
```

(When the markers were posted while the gate was still queued — the common case, since the agents run concurrently with the pipeline — no retry is needed.) Preserve required jobs and protected-environment approvals; no skipped or allowed-failure gate is acceptance. Core gates and database/E2E jobs retain their documented triggers on push pipelines; on a MERGE REQUEST they run only when the diff touches a code path (`.code_change_rules`, D-397) — except `unit_tests`. **On `dev` today the shared list still carries `.claude/**`, `.codex/**` and `.agents/**`, so an agent-tree-only MR runs all eight heavy jobs. Once #601 lands in MR !30 those three globs move out of the shared list onto a rule of `unit_tests`' own, and such an MR will then run `unit_tests` and no other heavy job — the change narrows coverage rather than widening it.** The rule exists because tests read `.claude/agents` and `.claude/hooks`; those trees remain code for the audit markers (`verify-audit-markers.sh`'s `CODE_TREES` is unchanged), so both markers stay required — with `secret_scan`, `audit_marker_gate` and `classification_guard` always running and `memory_guard` gated on the MEMORY files; web and schedule selectors run only their selected consumer and cannot acquire an unrelated blocking beta deployment.

## The reviewed-contract trap (most common MR-pipeline failure)

`.gitlab-ci.yml`, every `ci/gitlab/*` helper, and a set of guard scripts are **byte-pinned by SHA-256** in `ci/gitlab/pipeline-contract.json`, enforced by `gitlab_migration_validation` (`ruby ci/gitlab/verify.rb` → "helper X differs from its reviewed executable contract"). If your diff touches any pinned file:

1. `ruby ci/gitlab/refresh-contract.rb --accept-reviewed-contract`
2. Confirm the contract diff is exactly your files' hash rows — nothing else.
3. `ruby ci/gitlab/verify.rb` must print OK.
4. Commit the contract change together with (or immediately after) the edit, on the same branch.
5. **If `.gitlab-ci.yml` itself changed, lint it server-side before pushing:**

   ```bash
   python3 -c "import json;print(json.dumps({'content':open('.gitlab-ci.yml').read()}))" > /tmp/lint.json
   glab api --method POST "/projects/harvieux-enterprises-group%2Fatc/ci/lint" -H "Content-Type: application/json" --input /tmp/lint.json
   ```

   `verify.rb` models the rules but cannot see GitLab's own limits. `changes: paths:` caps at **50 patterns**; exceeding it makes the entire pipeline invalid — it is created `failed` with zero jobs, so nothing runs and nothing explains why. D-397 hit this with 52 patterns.

   Use the plain form above. Adding `dry_run` with `ref: <your feature branch>` reports
   `valid: false` / "The pipeline did not run" even on a correct file — `workflow:` only builds
   MR pipelines and pushes to `dev`/`release/*`, so the dry run has nothing to create. If you
   want the dry run, point it at `dev`.

Related fixture trap: `ci/gitlab/test-comparison-base.mjs` replays the default `before_script` in a throwaway repo and stubs a whitelist of scripts — a new `before_script` entry must be added to that whitelist (stub or copy) or `unit_tests` and `gitlab_migration_validation` fail with "No such file or directory".

## Issue closes on multi-issue MRs: manual, with evidence

**Issue autoclose is disabled on this project** — `Closes #N` in MR descriptions and commit messages does nothing, by design (GitLab issue numbers differ from the archived GitHub numbers, and autoclose stays off until the old→new mapping is verified). Consequences:

- Closing keywords are inert; the GitHub-era negation-blind-parser trap cannot fire. Still reference issues keyword-free (`refs #N`, `part of #N`) so a future autoclose re-enable can't surprise you.
- After the squash-merge, close each COMPLETED issue yourself: verify every acceptance criterion against the merged diff, post an evidence comment (merge commit SHA + file:line or test names), then close. **Completed means every criterion met** — "mostly done" is not completed.
- A PARTIALLY-completed issue is **closed and split** (D-358): before the MR merges, file a remainder issue (scope shipped + the MR, scope left with file paths, acceptance criteria; inherit labels/priority), cross-link both ways, then close the original with the evidence comment and a `remainder: #<new>` note.
- At merge, reconcile the intended close-set mechanically (`glab issue view <n>` per issue) — never trust prose.

## Merge queues (multiple MRs queued in sequence)

The GitHub-era #1671 findings carry over in GitLab terms:

1. **Rebase an MR exactly once: immediately before merging it.** A queued MR sitting behind dev costs nothing while it waits; every extra rebase is a full pipeline re-run AND stales both audit markers (head change).
2. **Process the queue strictly in sequence:** merge A → rebase B → re-audit B if `--gitlab --check` says stale (a head change always does) → merge B → ...
3. **Same-file sibling overlap legitimately re-audits** — a sibling merge touching this MR's files genuinely changes its diff content; that re-audit once caught a reintroduced bug (#1671 finding 2).
4. **MRs that touch contract-pinned files conflict with each other on `ci/gitlab/pipeline-contract.json`** — run them serially, never in parallel branches.

## Model selection

Default is the stable `sonnet` tier for both agents. The `opus` tier overrides it on the FIRST audit run, **split by trigger type** (D-317). Codex resolves both tiers through the compatibility mapping in `AGENTS.md`; other runtimes preserve the same tier names:

**Risk triggers → `opus` for BOTH agents.** On these diffs both reviewers' judgment-heavy checks (d091's blast radius, pre-pr's tests-for-intent and honesty-about-uncertainty) earn the stronger profile — the agents are the only review bench, so don't thin it where the risk lives:

- Diff includes a SQL migration (new tables, RLS policies, grants, column add/drop).
- Diff adds a net-new API route under `apps/*/src/app/api/`, a new Inngest function, or a cron handler.
- Diff includes webhook signature verification, idempotency rows, or state-machine transitions (`progressTo`, `transitionTo`, etc.).
- Diff adds a new service-role code path (page or route using the service-role client).

**Size-only trigger → `opus` for d091-reviewer only** (pre-pr stays `sonnet` — its checks don't scale with diff size the way blast-radius tracking does):

- Diff ≥ 20 files OR ≥ 1000 net-added lines, with no risk trigger hit.

Re-runs after fix-commits use the `sonnet` tier for both, even if the original first-run used `opus` — re-runs check known patterns, not new surface area. Exception: if the fix-commit itself introduced a risk trigger (rare), apply the rules above again. Use `fable` only when the operator explicitly requests deepest review or when capable reviewers disagree on a security-critical or architectural finding.

### Local mode (optional shift-left)

Both agents support a **local (pre-MR) review**: they produce and return the full report without posting anything. Use it on high-risk diffs (the Opus-trigger list above) to catch BLOCKERs before the push/pipeline/MR cycle. An MR-mode run is still required once the MR exists — local mode never satisfies the gate.

## Hard rules

- Don't run the audit agents in MR mode before the MR exists — the posting script requires the explicit MR URL and a clean checkout at its head (local mode is the sanctioned pre-MR path; it posts nothing).
- Don't manually post the `<!-- d091-audit:v1 -->` / `<!-- prepr-audit:v1 -->` marker notes — let the agents do it via the script.
- Don't merge an MR with a failing or pending pipeline.
- Don't bypass protected-branch rules, force-push to `dev`/`main`/`release/*`, merge into `main`, or open/merge `release/*` MRs.

-----

## Historical: GitHub-era mechanics (pre-suspension, before 2026-10)

> The GitHub account `jharvieux` was suspended ~2026-09-30 and the repo moved to GitLab. Everything below describes the dead GitHub setup — `gh` commands no longer work, `pr-audit-section-check` no longer exists, and GitHub PR numbers are NOT GitLab MR IIDs. Kept for interpreting archived PR history and MEMORY entries only.

- The `pr-audit-section-check` workflow gated merges on `<!-- d091-audit:v1 diff:<hash> -->` markers (hash-only — no head binding; `update-branch` without a diff change did NOT stale an audit, unlike GitLab). Posting went through `scripts/post-audit-comment.sh <pr-number> <marker> <report>` against the GitHub files API; `--check <pr-number>` reported marker freshness.
- GitHub's closing-keyword parser was negation-blind ("does not close #N" closed #N) and read squash-commit autofill — the source of the keyword-free referencing rule above. GitLab's disabled autoclose makes the trap inert, but the referencing rule stands.
- Merge trains: `gh pr update-branch` exactly once before merge; `BEHIND` was harmless (files-API diff pinned to the old merge-base); GHAS bot PR comments had to be dispositioned before every merge (`gh api repos/{o}/{r}/pulls/<n>/comments`).
- Green-but-blocked merges were diagnosed with REST (`gh api -X PUT .../pulls/<n>/merge`), which named the exact unmet requirement — typical causes were a cancelled required check from a superseded concurrency-group run (`gh run rerun`) or a wedged queued CodeQL status.
- Exemptions were Dependabot PRs and doc-only PRs; `e2e`/CodeQL skipped via a `detect-changes` gate.
