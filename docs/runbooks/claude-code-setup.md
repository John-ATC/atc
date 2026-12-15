# Claude Code — per-developer setup

`.claude/settings.json` is **tracked** (`git ls-files .claude/settings.json`;
the `.gitignore` comment near line 58 says why): it is the shared hook and
plugin config, committed so every contributor and every Claude Code session
sees the same wiring. Nothing needs pasting by hand. Per-user state
(permission allowlists, personal plugins, `GH_CONFIG_DIR`) goes in
`.claude/settings.local.json`, which is gitignored; Claude Code merges the two
with the local file taking precedence. MCP server tokens live in
`~/.claude.json`, never in the repo.

The shared assets (slash commands, hooks, subagents, skills) live under the
tracked `.claude/commands/`, `.claude/hooks/` and `.claude/agents/`
directories. A clean checkout already has them wired; the sections below say
what each piece does.

Worktrees: a session started in a git worktree reads that worktree's own
`.claude/settings.json`, but not the main checkout's untracked
`settings.local.json`, so any per-user setting it holds may be missing there.

## What the shared config wires in

`enabledPlugins`: `frontend-design@claude-plugins-official`.

| Event | Hook (`.claude/hooks/`) | What it does |
|---|---|---|
| PreToolUse (`Edit\|Write\|NotebookEdit`) | `block-spec-memory-edits.mjs` | Blocks edits to `specs/**` (read-only source of truth per CLAUDE.md) and any change to MEMORY.md that is not a pure prepend (history is append-only). Fails closed on parse/read errors. |
| PostToolUse (`Edit\|Write`) | `lint-changed-file.mjs` | Runs eslint on every TS/TSX edit in `apps/main` or `apps/rag` (~0.8s). Exit 2 surfaces lint errors to the agent so they are fixed in-loop instead of at CI. Skips test directories, generated output, and files outside the two apps. |
| Stop | `typecheck-changed-workspaces.mjs` | Runs `tsc --noEmit` at turn-end on any workspace with uncommitted TS changes (~45s per workspace). Skips entirely when `git status` shows no TS changes. Exit 2 prompts Claude to address it before the next turn. |
| Stop | `run-affected-tests.mjs` | Runs `vitest run --related` on the files `git status` shows as changed (`.ts`, `.tsx`, `.js`, `.jsx`, `.md`), so a behavior change that breaks a test importing it surfaces at turn-end. Exit 2 with the output on failure. |
| Stop | `migration-runbook-reminder.mjs` | When the working tree, or commits not yet pushed, touch `**/supabase/migrations/` or `db/*snapshot*.sql`, prints the `docs/runbooks/migrations.md` checklist (exit 2 so it reaches the agent). It can fire on a turn where nothing changed, because unpushed commits count. |

`edit-targets.mjs` is a shared helper the hooks import, not a hook itself.

Subagents under `.claude/agents/` are auto-discovered: `d091-reviewer`,
`pre-pr-reviewer`, `defect-reviewer`, `acceptance-verifier`, and
`sweep-executor`. The reviewers are read-only auditors; CLAUDE.md "Pull
requests" says which a PR needs. Slash commands live in `.claude/commands/`
(`/fix-bugs`, `/issue-sweep`, `/memory-entry`).

## Optional MCP servers

The two project Supabase databases are accessible via read-only MCP servers
if you've configured a personal access token. Each developer wires their
own — tokens stay in `~/.claude.json`, not in this repo.

Generate a PAT at <https://supabase.com/dashboard/account/tokens>, then:

```bash
# RAG db
claude mcp add supabase-rag --scope user -- \
  npx -y @supabase/mcp-server-supabase@latest \
  --read-only --project-ref=jjznkprbotkqqnuvcost --access-token=<PAT>

# Main db
claude mcp add supabase-main --scope user -- \
  npx -y @supabase/mcp-server-supabase@latest \
  --read-only --project-ref=mfaknjyqiwcjojukcnea --access-token=<PAT>
```

Both stay `--read-only` to honor the CLAUDE.md rule against prod writes.

Restart Claude Code after `claude mcp add` so the tools register.

## Verifying the hook is active

In any Claude Code session in a checkout of this repo:

```bash
echo '{"tool_name":"Edit","tool_input":{"file_path":"'"$CLAUDE_PROJECT_DIR"'/specs/foo.md","old_string":"a","new_string":"b"}}' \
  | node "$CLAUDE_PROJECT_DIR/.claude/hooks/block-spec-memory-edits.mjs"; echo "exit: $?"
```

Expected output: a `BLOCKED:` message and `exit: 2`. If you get `exit: 0`,
the hook isn't taking the input correctly — check that `node` resolves and
the path is right.
