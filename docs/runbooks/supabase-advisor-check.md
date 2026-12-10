# Supabase Security Advisor CI check

> **Status (2026-12-10).** The check is the `supabase_advisor` job of `.github/workflows/scheduled.yaml` (Mondays 09:00 UTC). It is **switched off** until the operator stores the token and lists the job (see "Operator action required"). When it fails it opens, or comments on, one issue titled `Scheduled job failing: supabase_advisor` that holds only a link to the run: the repository is public, so the findings are printed nowhere. To read them, run the check locally ("Responding to a finding"). The pre-2026-10 workflow that pasted findings into an issue is history (`ci/legacy-github-workflows/supabase-advisor-check.yml`).

Weekly guard that polls the Supabase Security Advisor for the `atc-main` and
`atc-rag` projects and fails (opening a tracked issue) on any WARN+ finding not
in the accepted-risk baseline. Closes the gap where project/platform config
(leaked-password protection, SECURITY DEFINER RPC exposure, extensions in
`public`, RLS-without-policy) had no CI coverage — only the SQL layer did.

Issue: #1635.

## Moving parts

| Piece | Path |
| --- | --- |
| Job | `supabase_advisor` in `.github/workflows/scheduled.yaml` (GitHub Environment `supabase-advisor`); the GitLab job of the same name is no longer scheduled |
| Workflow (history) | until 2026-10: `.github/workflows/supabase-advisor-check.yml`, now a frozen record in `ci/legacy-github-workflows/` |
| Check script | `scripts/check-supabase-advisors.ts` |
| Project config | `.github/supabase-advisor-config.json` |
| Accepted-risk baseline | `scripts/supabase-advisor-baseline.txt` |

The check calls the Management API endpoint (experimental)
`GET https://api.supabase.com/v1/projects/{ref}/advisors/security` per project,
keeps only `WARN`/`ERROR` lints, drops any whose `<project-name>:<cache_key>` is
in the baseline, and exits non-zero if any remain. On failure the workflow opens
(or comments on) the single issue named in the status note above; the job log shows
only the check's name and exit code.

## Operator action required (one-time)

The check needs a Supabase Management API token. **No such secret exists in CI
today**, so the job stays off; started by hand without it, it fails loud.

1. Create a Supabase Personal Access Token (Supabase dashboard → Account →
   Access Tokens) scoped to at least `database:read` + `advisors_read`.
2. Store it as the secret **`SUPABASE_ACCESS_TOKEN`** of the GitHub Environment
   **`supabase-advisor`** (not as a repository secret). That Environment must be
   limited to the `dev` branch before the secret goes in.
3. Add `supabase_advisor` to the repository variable `ATC_SCHEDULED_JOBS`
   (exact spelling, comma-separated, no spaces). A malformed value fails the
   `schedule_gate` job and opens an issue.

Project refs are already in `.github/supabase-advisor-config.json` (they are
semi-public — they appear in each project's URL/anon key). No secret needed for
those.

## Responding to a finding

When the tracked issue appears, run `SUPABASE_ACCESS_TOKEN=… pnpm tsx scripts/check-supabase-advisors.ts`
locally to see the findings (never paste them into the public issue). For each finding either:

- **Fix it** (preferred). E.g. the currently-open
  `auth_leaked_password_protection` on `atc-main` is fixed by enabling
  "Leaked password protection" in the Auth settings — a dashboard toggle, so per
  CLAUDE.md it needs operator approval, not an agent flipping it.
- **Accept it** — add the `baseline key` line printed in the output to
  `scripts/supabase-advisor-baseline.txt` with an inline reason. Only do this
  when the finding is genuinely intentional.

## Currently baselined (accepted) findings

- `atc-main` — 3× `authenticated_security_definer_function_executable`
  (`auth_user_can_access_conversation`, `auth_user_in_tenant`,
  `tenant_is_active`): intentional RLS-policy helper functions (#1369).

The former `atc-rag` `extension_in_public` findings for `vector` and `pg_trgm`
were removed by migration `20260902082656_relocate_vector_and_trgm_extensions.sql`.
They are no longer accepted-risk baseline entries.

`auth_leaked_password_protection` (atc-main) is intentionally **not** baselined —
it is actionable and will surface until enabled.
