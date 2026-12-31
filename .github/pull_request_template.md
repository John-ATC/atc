## What changed

<!-- One short paragraph: the problem, and what this PR does about it. -->

## Verification

<!-- The commands you ran and what they returned, for example `pnpm verify` (exit 0),
     a named test file, or a mutation you made to prove a new test can fail.
     Cite raw-log paths or `rtk recall` hashes for long runs. "Tests pass" on its own is not enough. -->

## Risk

<!-- What could break, for whom, and how you would notice. Name the risk triggers from
     docs/runbooks/pr-workflow.md ("Model selection") that this diff hits, or say "none". -->

## How to revert

<!-- Application code: docs/runbooks/rollback-application.md. Say whether a plain revert is enough.
     Migration: docs/runbooks/rollback-database.md. Say whether the migration is reversible,
     and if it is not, what a revert would need. -->

## Issues

<!-- Keyword-free references only: `refs #N` for an issue this PR finishes, `part of #N` for one that stays
     open. Never "Closes/Fixes/Resolves #N": GitHub would close the issue on merge. Close each issue by
     hand after the merge, with evidence for every acceptance criterion (docs/runbooks/pr-workflow.md).
     No issue: write "None".

     Then one line for EVERY criterion of each issue, numbered by the top-level bullets of its
     Acceptance section (1, 2, 3 …). The `acceptance_gate` check refuses a missing or invented one:

     #N.1: met — <evidence: a command and its result, file:line or a test name>
     #N.2: split → #M                 (M: another issue, open)
     #N.3: question — <the question put to the operator>
     #N.4: not in this PR → #M        (only with `part of #N`; M: an open issue, #N itself allowed)
     #N: no acceptance section — <what was checked instead>     (only when the issue has none)

     Only a pull request opened by Dependabot itself is exempt from that check.
     Name no other issue here. After editing this text, re-run the `acceptance_gate` job. -->

## Follow-ups / not in scope

<!-- Each deferred item links the GitHub issue that tracks it. Every #N in this section must be an open
     issue, or `acceptance_gate` fails; write a pull request as "PR 123", without the #. -->
