# Day-1 security scan — 2026-06-23

Point-in-time output of the [defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness) Day-1 loop (`/threat-model` → `/vuln-scan` → `/triage` → `/patch`), run statically (read-only; no code executed) against `apps/main` and `apps/rag` @ `a1deac27`.

> **Sensitive.** These files enumerate real, confirmed vulnerabilities with exploit reasoning. Keep in the private repo.

## Contents
- `THREAT_MODEL-main.md`, `THREAT_MODEL-rag.md` — threat models (entry points, assets, threats, mitigations).
- `VULN-FINDINGS-{main,rag}.{json,md}` — raw scan candidates (28 main + 10 rag = 38).
- `TRIAGE.{json,md}` — adversarially verified verdicts (14 confirmed real, 16 defense-in-depth LOW, 5 operational, 3 false-positive).
- `PATCHES.md` + `PATCHES/bug_NN_*/patch.diff` — 8 inert candidate diffs (not applied; first-draft, unreviewed by the per-patch reviewer pass).

## Confirmed findings → GitHub issues

| finding | sev | issue | candidate patch |
|---|---|---|---|
| F-pay-01 | HIGH | [#231](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/231) | bug_01 (fix PR in progress) |
| F-sm-01 | MED | [#232](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/232) | bug_05 (needs migration) |
| F-sm-02 | MED | [#233](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/233) | — (needs migration) |
| F-sm-03 | MED | [#234](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/234) | — |
| F-auth-01 | MED | [#235](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/235) | — (needs product decision) |
| F-leak-01 | MED | [#236](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/236) | bug_02 |
| F-ssrf-01 | MED | [#237](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/237) | bug_04 |
| F-tok-02 | MED | [#238](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/238) | bug_03 |
| F-rag-pii-02 | MED | [#239](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/239) | bug_06 |
| F-rag-wh-01 | MED | [#240](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/240) | bug_07 |
| F-rag-wh-02 | MED | [#241](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/241) | — |
| F-tok-01 | MED | [#242](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/242) | — |
| F-inp-02 | MED | [#243](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/243) | — |
| F-rag-pii-01 | LOW | [#244](https://gitlab.com/harvieux-enterprises-group/atc/-/issues/244) | — |

The 16 defense-in-depth LOW items and 5 operational/unconfirmed items are listed in `TRIAGE.md` with recommendations (not individually ticketed).

## Method caveats
- Triage used **votes=1** on the 16 MED+HIGH (dedicated adversarial verifier each); LOWs triaged inline against the exclusion rules.
- Candidate patches are **inert and first-draft** — apply via the normal PR flow (`pnpm verify` + d091/pre-pr reviewers).
- Day-1 is the *static* loop. Day-2 (`vuln-pipeline run`) is execution-verified and C/C++-oriented; not applicable to this TS monorepo as-written.
