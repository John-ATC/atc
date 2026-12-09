# CI runners — process topology and the one-block-per-process invariant

> **ATC no longer uses these runners (D-411, 2026-12).** ATC's CI runs on GitHub-hosted runners (`.github/workflows/verify.yaml`, `docs/cicd/github-actions-port.md`). The runners described here still serve aop, Harvey and ci-infrastructure on GitLab, and they run ATC's GitLab mirror pipeline only if the mirror's CI is left enabled. Nothing below is a rule for ATC pull requests.

CI runs on self-hosted `gitlab-runner` processes on the operator's Mac (10 CPU / 16 GiB), each
driving containers inside a colima VM. **None of that configuration is in this repo** — it lives in
`~/.gitlab-runner/*.toml` and `~/Library/LaunchAgents/harvieux-gitlab-*.plist` on one machine, where
no CI check and no review will notice it drifting. This runbook is the repo-side record of what that
host state is and which parts of it are load-bearing (#585).

Everything below was verified against the live host on 2026-10-17. `gitlab-runner` is 19.4.1 on
`darwin`; all four runners report `online`.

## Topology — four processes, one runner block each

| launchd label | config (`~/.gitlab-runner/`) | colima VM | `concurrent` | blocks | runner id | tags | container cap |
|---|---|---|---:|---:|---|---|---|
| `harvieux-gitlab-linux` | `harvieux-linux.toml` | `gitlab-ci` | 1 | 1 | `owned-linux` 57284963 | `atc, owned, owned-linux, linux, docker` | 3 GiB / 3 CPU + 1536m service |
| `harvieux-gitlab-ci` | `harvieux-ci.toml` | `gitlab-ci` | 1 | 1 | `owned-build-4g` 57288043 | `atc, owned-build-4g, linux, docker` | 4 GiB / 3 CPU |
| `harvieux-gitlab-isolation` | `harvieux-isolation.toml` | `gitlab-ci` | 1 | 1 | `owned-atc-isolation` 57294667 | `atc, owned-atc-isolation, linux` | 3 GiB / 3 CPU + 1536m service |
| `harvieux-gitlab-light` | `harvieux-light.toml` | `gitlab-light` | 2 | 1 | `owned-light` 57528452 | `owned-light` | 1200m / 1 CPU |

**Three of the four share the single `gitlab-ci` VM** (4 CPU / 6 GiB). Only `owned-light` is on its
own VM (`gitlab-light`, 2 CPU / 3 GiB). That overcommit is unsettled — see "Capacity ceiling" below.

Runner scope differs and matters when you change tags: `owned-linux`, `owned-build-4g` and
`owned-light` are **group** runners serving every repo in `harvieux-enterprises-group` (atc, aop,
Harvey, ci-infrastructure); `owned-atc-isolation` is a **project** runner, locked, `ref_protected`.
All four are `run_untagged: false`.

Routing in `.gitlab-ci.yml`: the `default:` tag list is `atc, owned, linux`, which matches
`owned-linux` (the `default:` block in [.gitlab-ci.yml](../../.gitlab-ci.yml)). Jobs override it —
`guards_build` → `owned-build-4g`; `secret_scan`, `audit_marker_gate` and `classification_guard`
→ `owned-light`; `database_isolation` and `e2e_local` → `owned-atc-isolation`. `memory_guard`
takes the default, so it lands on `owned-linux`. Job names rather than line numbers on purpose:
the anchors that used to be here all broke the first time the file grew (D-397).

Each process has its own `--working-directory` (`builds`, `linux-builds`, `isolation-builds`,
`light-builds` under `~/.gitlab-runner/`) and its own `StandardOutPath` / `StandardErrorPath`
(`~/harvieux-gitlab-<name>.{out,err}.log`). Sharing a build directory between processes would be a
new failure mode; don't.

## The invariant

> **A process's number of `[[runners]]` blocks must not exceed its `concurrent`.**

`gitlab-runner` starts exactly `concurrent` worker goroutines, and a worker holds the **global**
build slot for the whole duration of GitLab Workhorse's long poll (`-apiCiLongPollingDuration`,
default 50s). With N blocks in one `concurrent = 1` process, a job queued for block B waits up to
(N−1)×50s while the single worker is parked polling the other blocks. One block per process means
the parked poll is always against the block that has work, so GitLab wakes it immediately.

`gitlab-runner`'s own advice goes one further and recommends `concurrent` ≥ blocks + 1, so a spare
worker is always free to poll; the warning below fires on the weaker condition (`concurrent` <
blocks), and blocks ≤ `concurrent` is the line this host holds.

Raising `concurrent` instead of splitting the process is a different change: `concurrent` is also
the global build-slot count, so it permits more parallel heavy containers on an already-overcommitted
VM. The current processes stay `concurrent = 1` deliberately — `owned-atc-isolation` in particular,
because `database_isolation` and `e2e_local` assume exclusive resource ownership (D-388, D-389).

### What violating it costs — measured twice

- **#580** — three blocks in `harvieux-ci.toml`. Splitting `owned-linux` out took `owned-linux`
  inter-job gaps from 102s each to 1–2s each: total inter-job idle **562s → 10s**, pipeline
  first-start-to-last-finish **2428s → 545s** (pipelines 2958481998 → 2958946384). ~552s per pipeline
  is directly attributable; the rest of the wall-clock drop was cross-repo contention (#579).
- **#584** — the remaining pair. `guards_build` created→started pickup went **51s → 0s**, measured by
  retrying *the same job* on the same pipeline (17258298051 → 17258617748). The 51s was reproducible,
  not a single sample: the five preceding pipelines measured 51/51/42/76/48s, matching the 50s
  long-poll timeout exactly.

The resulting rule is MEMORY **D-393** (diagnosis + first split) and **D-394** (the last pair). Both
`harvieux-ci.toml` and `harvieux-linux.toml` carry a header comment stating it, so the next person to
open the file sees it before editing.

### The cheap check

`gitlab-runner` 19.4.1 diagnoses the violation itself at startup:

```
- Worker starvation bottleneck: 'concurrent' setting (1) is less than number of runners (2)
```

That line appearing in a process's `~/harvieux-gitlab-<name>.err.log` after a restart means the
invariant is broken in that process. Today all four are clean:

```bash
for f in ~/harvieux-gitlab-*.err.log; do
  printf '%-44s %s\n' "$(basename "$f")" "$(grep -c 'Worker starvation bottleneck' "$f")"
done
```

`harvieux-gitlab-ci.err.log` still shows 8 historical hits — all predate its split (the last is the
`(1) < (2)` warning from before #584; the restart after it logs none). Count from the most recent
`Starting multi-runner` line, not from the top of the file. The generic `Request bottleneck` and
`Build limit bottleneck` advisories are expected at `request_concurrency = 1` and are not this
problem.

## Adding a runner without regressing #580

1. **New process, not a new block.** Write a fresh `~/.gitlab-runner/<name>.toml` with `concurrent`
   at least the number of blocks it holds — in practice one block, `concurrent = 1`. Do not append a
   `[[runners]]` block to an existing `concurrent = 1` config. `~/.gitlab-runner/harvieux-ci.toml.bak-*`
   is a timestamped pre-split backup and a worked example of the shape the invariant forbids.
2. **Copy a working plist.** Take `harvieux-gitlab-isolation.plist` as the template and change the
   `Label`, `--config`, `--working-directory`, `--service`, and both log paths. **Keep the
   `caffeinate -s` wrapper** (`ProgramArguments` starts `/usr/bin/caffeinate -s` ahead of
   `gitlab-runner`): it predates this work and exists because macOS maintenance sleep was root-caused
   as a CI flake source. A process added without it fails intermittently and confusingly overnight.
   Keep `KeepAlive` and `RunAtLoad` true.
3. **Decide the VM.** A new heavy runner on `gitlab-ci` adds to the overcommit below. Give it its own
   colima profile unless you have checked the sum.
4. **Load it:** `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist`.
5. **Check the diagnosis** — the starvation grep above against the new process's `.err.log`, plus
   `launchctl list | grep harvieux` (second column is the last exit status; it should be `0`) and the
   runner reporting `online`:
   ```bash
   glab api runners/<id> | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['status'],d['tag_list'])"
   ```
6. **Update the table at the top of this file in the same change.** This document is the only
   repo-side copy.

## Restart and reload, safely

**Never reload a process while one of its jobs is running** — the build is killed and the pipeline
fails with a runner-system failure.

Both checks are needed, because the group runners serve all four repos and `glab ci list` only sees
one project at a time:

```bash
glab ci list --status running --repo harvieux-enterprises-group/atc
DOCKER_HOST=unix:///Users/johnharvieux/.colima/gitlab-ci/docker.sock docker ps
```

(`gitlab-light`'s socket is `~/.colima/gitlab-light/docker.sock`.) A live build shows as a container
named `runner-<short-token>-project-<id>-concurrent-0-…-build`; resolve the project with
`glab api projects/<id>`. An empty `glab ci list` for atc does **not** mean the VM is idle — when this
runbook was written, atc had no running pipeline while a Harvey build (project 87481294) was live on
`gitlab-ci`.

Reload once it is quiet, then confirm:

```bash
launchctl kickstart -k gui/$(id -u)/harvieux-gitlab-ci   # -k: stop then restart
launchctl list | grep harvieux
```

Afterwards check that **every** runner — not only the one you touched — reports `online` via the
`glab api runners/<id>` call above, and grep the restarted process's `.err.log` for the starvation
line. `shutdown_timeout = 0` in every config means a stop does not wait on an in-flight build, which
is exactly why the pre-check matters.

## Capacity ceiling — open risk, not a settled design

The `gitlab-ci` VM is **6 GiB / 4 CPU**, and the container caps of the three processes on it now total
**~11.5 GiB** (3 + 4 + 3 GiB, plus two 1536m service caps) against 9 CPU of caps against 4.

This has been fine so far, and the reason is worth knowing: Docker limits are ceilings, not
reservations. `owned-linux` + `owned-build-4g` have overlapped since #580 without an OOM because
typecheck/lint/unit_tests use far less than their cap. What the #584 split newly permits is the one
pair that genuinely wants its memory — `guards_build` (recorded in `ci/gitlab/README.txt` as failing
at 3 GiB and peaking at its 4 GiB ceiling) alongside `database_isolation` / `e2e_local`, whose
D-388/D-389 reasoning assumes exclusive ownership.

**[#588](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/588) carries this and is
operator-pending.** Per SESSION.md it gates playing `database_isolation` / `e2e_local`: do not run
those manual jobs until #588 is settled.

A `resource_group` was the original proposal there and **does not work** — a job may belong to
exactly one group, and the two isolation jobs are already in different ones (`atc-shared-test-db`
and `atc-local-e2e-service`), so no single group serialises `guards_build` against both. Putting
`guards_build` in `atc-shared-test-db` would cover `database_isolation` but not the heavier
`e2e_local` pair, while dragging the build into serialising against `test_database_drift`,
`nightly_full_test` and `deploy_staging`. The remaining options are resizing `gitlab-ci` to
~9–10 GiB — which costs downtime plus headroom the operator's local `pnpm verify` already contends
for (#586) — or accepting the overcommit deliberately. Treat the current numbers as a known
overcommit under review, not as a capacity plan.

A related constraint from D-392: `owned-light`'s 1200m cap **cannot complete `pnpm install`**
(`cve_scan` and `contract_tests` were OOM-killed at exit 137 mid-install). Only jobs that override the
default `before_script` to skip bootstrap can route to `owned-light`.

## Shared-test-DB serialization is GitLab-side, not runner-side

Runner topology changes let jobs on different runners overlap that previously could not. That does
**not** weaken the shared-test-DB guarantee, because serialization is enforced by GitLab's
`resource_group`, which is independent of how many runner processes exist or what `concurrent` is set
to:

| job | resource group |
|---|---|
| `database_isolation` | `atc-shared-test-db` |
| `test_database_drift` | `atc-shared-test-db` |
| `e2e_local` | `atc-local-e2e-service` |
| `nightly_full_test` | `atc-shared-test-db` |
| `deploy_staging` | `atc-shared-test-db` |
| `deploy_production` | `atc-production-release` |

No `owned-linux` gate declares a resource group — this repo's convention for "does not touch the
shared test DB". When you split or merge runner processes, leave `resource_group` alone; when you add
a job that touches the shared test DB, it needs `atc-shared-test-db` regardless of which runner it
lands on.

## Related

- Issues: [#580](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/580) (root cause, first
  split), [#584](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/584) (last pair),
  [#585](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/585) (this runbook),
  [#588](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/588) (capacity),
  [#586](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/586) (local verify flake under
  CI load)
- MEMORY: D-393, D-394 (the invariant), D-392 (light-runner routing), D-388, D-389 (isolation-job
  capacity assumptions)
- `ci/gitlab/README.txt` — `guards_build` memory evidence
