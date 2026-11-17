# Session triage

Triage is **manual** — it no longer runs automatically at session start. Run this sweep when the user asks for it (e.g. "run triage", "triage open issues/MRs", or `/triage`). Goal: surface anything the user would otherwise have to ask about, and silently fix anything that doesn't need judgement.

All commands are `glab` (GitLab) — `gh` is dead with the suspended GitHub account. `glab api` has no `--jq`; pipe JSON to `python3`. Issue autoclose is disabled: closes are always manual, with evidence.

When you finish, post the state-summary blocks at the bottom of this file.

## Open issues

Enumerate open GitLab issues:

```bash
glab issue list --output json   # or: glab api "projects/:id/issues?state=opened&per_page=100" (paginate)
```

For each issue:

- **`nightly-failure` label** — read the failing test names. If a single test failure is clearly fixable from the diff history (e.g. snapshot drift, fixture mismatch), open a fix branch + MR. Otherwise include in the state summary as "needs decision."
- **`regression-suspected` label** — read the failure comment. If the regression is a known-broken transitive (e.g. vite 8 / vitest break), add a Renovate ignore (`packageRules` entry in `renovate.json` — a contract-pinned file, so follow the reviewed-contract rule) + close with evidence. Otherwise surface as "needs your call."
- **`recovered-from-github` / `needs-reconciliation` labels** — migration-recovery provenance; don't work these as engineering issues. Reconciliation passes are tracked by their own tracker issues.
- **Customer/tenant-reported bug labels** (`customer-reported`, `tenant-admin-reported`) — DON'T auto-fix. Surface in the state summary; the user routes these.
- **Any issue without a label** — DON'T auto-fix. Surface and ask.

**Assign exactly one workload-tier label (`haiku`, `sonnet`, `opus`, or `fable`) to every agent-doable engineering issue.** These are durable label names shared across agent runtimes; preserve them exactly. Codex resolves them through the compatibility mapping in `AGENTS.md`. Any issue that an agent can implement without human judgement — i.e. NOT `customer-reported` / `tenant-admin-reported`, and NOT an unlabeled issue that needs routing — gets exactly one tier label added with `glab issue update <n> --label <tier>`. The label routes the work; it does not mean "fix it now." Escalate on **risk category, not diff size**. Apply `fable` when the issue requires security-critical architecture, cross-system threat reasoning, or final adjudication after capable reviewers disagree. Otherwise apply `opus` when ANY of these hold:

- It involves a SQL migration (new tables, RLS policies, grants, column add/drop).
- It adds a net-new API route under `apps/*/src/app/api/`, a new Inngest function, or a cron handler.
- It touches webhook signature verification, idempotency rows, or state-machine transitions.
- It adds a new service-role code path.
- It touches permission-matrix or auth-adjacent logic.

Apply `haiku` when ALL of these hold: single file, no control-flow change — docs, typos, copy, config values, label/metadata chores.

Otherwise apply `sonnet` — the default, including large multi-file mechanical work. When scope can't be estimated from the issue text, default to `opus` and say so in the state summary. Do NOT add a tier label to issues that need a human — those are surfaced, not labeled. If an issue already carries a tier label, leave it unless its scope has clearly changed. Note: the MR-**audit** tier selection in `pr-workflow.md` is a separate heuristic and still uses diff size — this section only governs which profile executes the fix.

Fix-MRs opened during triage carry the `auto-triaged` label and a comment referencing the source issue.

## Open MRs

Enumerate open MRs:

```bash
glab mr list --output json   # fields of interest: iid, title, detailed_merge_status, source_branch, head_pipeline.status
```

For each MR, classify:

- **Mergeable + pipeline fully green** → squash-merge (`glab mr merge <iid> --squash --remove-source-branch --yes`), then close its issues manually with evidence. No judgement needed.
- **Behind dev** → rebase exactly once, immediately before its turn to merge (`glab mr rebase <iid>`); a rebase changes the head and stales both audit markers, so check `scripts/post-audit-comment.sh --gitlab --check "$MR_URL"` and re-dispatch the audit agents if stale. Never rebase queued MRs proactively.
- **`audit_marker_gate` red, everything else green** → read the job log. It names the cause:
  - **Markers missing or stale.** If the MR is Claude-authored, dispatch the audit agents, then retry the gate job (`glab api -X POST projects/:id/jobs/<job-id>/retry`). If it is human-authored, surface it.
  - **An operator-protected path changed without an `Operator-Approved-Path:` trailer** (#632). Surface it to the operator. Never add the trailer on their behalf without their approval.
  - **A current note has an open must-fix finding.** Re-dispatching the agents cannot clear this. Fix the finding and push, or dismiss it with a reason (`scripts/post-audit-comment.sh --dismiss`). Then retry the job. Once three review rounds have run, surface it to the operator instead (`docs/runbooks/pr-workflow.md`, "Review rounds").
- **Pipeline blocked on a manual job** → play it only if it's a test/validation job; deploy and release jobs are the operator's.
- **Merge conflict** — if the conflict is one we know how to resolve (event-registry additions, ai-batch-flush additions, route registrations, service-role-allowlist.js additions — additive lists; `ci/gitlab/pipeline-contract.json` — regenerate, never hand-merge), rebase + resolve + push. Otherwise surface as "needs your call."
- **Renovate MRs** (`dependency_updates` output) — audit-exempt version bumps; merge when green unless flagged break-risk (vite/vitest/esbuild — see MEMORY), which get "verify carefully," never blind-merged.
- **Open > 7 days with no progress** — surface for triage; ask whether to close or push forward.

## Security & quality alerts

GitHub's GHAS surfaces (Dependabot/code-scanning/secret-scanning alert APIs) are gone. The equivalents are **in-pipeline artifacts** plus the Supabase advisors:

```bash
# Latest dev pipeline's security artifacts:
glab api "projects/:id/pipelines?ref=dev&per_page=1"          # pipeline id
# cve_scan job artifact: pnpm-audit-high.json (high-severity audit JSON)
# semgrep_source_analysis artifact: semgrep.json
# secret_scan: gitleaks findings fail the job — a red secret_scan IS the alert
# Scheduled-pipeline health (nightly, contracts, prod-drift, supabase-advisor):
glab api "projects/:id/pipelines?source=schedule&per_page=20"
```

Posture is **auto-fix the safe, surface the rest**:

- **CVEs (`pnpm audit` via cve_scan / dependency_review)** — for an alert with a patched version, open a bump MR; for a transitive dep, prefer a **bounded** `overrides` entry in `pnpm-workspace.yaml` (pnpm 11 does NOT read `pnpm.overrides` from `package.json`) held *within the advisory's patched major* — never an unbounded `>=`. Group by package; one change can clear many alerts. Dev-tooling bumps with known break-risk still get an MR, flagged "verify carefully."
- **Semgrep findings — triage by location.** Findings in production app code (`apps/*/src/**`, not tests/fixtures/scripts) → open a fix MR, and pin the new security behavior with a test. Findings in test files, fixtures, or dev-only scripts → add a targeted ignore in `ci/gitlab/semgrep.yml` with a one-line reason (contract-pinned file — reviewed-contract rule applies). **Never suppress a finding in shipped code without fixing it.**
- **Secret scan (gitleaks) — verify before alarm, never echo.** Decode/inspect the flagged value (mask it in any output). A real production credential → **STOP and surface for rotation**; do NOT suppress. A local-dev key, test fixture, or detector false-positive → add the fingerprint to `ci/gitlab/gitleaks-history.ignore` / the exceptions file with an explaining comment (contract-pinned — reviewed-contract rule applies).
- **Supabase advisors (`get_advisors` security + performance, both projects) — surface, don't auto-fix.** Every remediation touches the prod DB, which the "no prod deploys without asking" rule gates. RLS-enabled-no-policy on a service-role-only table is safe-by-design (deny-all) — note and move on. `SECURITY DEFINER` RPC exposure, disabled leaked-password protection, extension-in-public, etc. → surface for the operator's call.

## What triage MUST NOT do

- Don't merge MRs whose only blocker is a real test/typecheck failure on the application surface (those need investigation).
- Don't override protected-branch rules or skip required pipeline jobs.
- Don't rebase an MR more than once per session — repeated rebases with no other changes waste pipeline cycles AND stale audit markers each time.
- Don't suppress a gitleaks finding without first decoding/verifying it is NOT a live production credential — and never paste the secret value into chat or a comment.
- Don't play manual deploy/release jobs (`deploy_*`, `create_release_branch`, `inngest_sync`) — operator-only.

## Output format

After the sweep, report:

```
Triage:
- Merged: !X, !Y (issues closed with evidence: #A, #B)
- Rebased: !Z
- Opened fix MR for issue #N (auto-triaged)
- Labeled for model: #A (opus), #B (sonnet)
- Needs your call:
  - MR !M — <one line: what's blocking, what I'd do if I knew the answer>
  - Issue #P — <one line: why I can't auto-fix>
- Skipped: !Q (Renovate, waiting on pipeline)
Security:
- CVE scan: <state> (bump MR !R / bounded override / surfaced)
- Semgrep: <state> (fixed !S, ignored N test/script with reason)
- Secret scan: <state> (ignored N false-positive / SURFACED for rotation)
- Scheduled pipelines: <nightly/contracts/prod-drift/supabase-advisor states>
- Supabase advisors: <N security / N perf> surfaced
```

If nothing needed action: `Triage: clean — nothing open needed attention.` and `Security: clean.`
