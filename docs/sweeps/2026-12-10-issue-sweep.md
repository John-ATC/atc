# Issue sweep — 2026-12-10

Durable digest, written at wrap-up. The working ledger (`issue-sweep-ledger.json`,
gitignored, in the supervisor's checkout) lived in a cloud container and goes away with
it, so everything an operator or a later session needs is here.

The sweep ran on GitHub (`John-ATC/atc`) from a cloud session, in three rounds: round 1
was the plan the operator approved, round 2 worked issues the sweep itself had filed,
and round 3 ("Pick up new work") took the two remaining issues that needed no operator
decision (#735, #681).
Another session was merging CI work into `dev` at the same time; its issues and merges
are not part of this sweep.

## Operator approvals and rulings, verbatim

> "Go plus include tinfoil changes"

> "Zero decimal currencies not allowed"

> "That was supposed to say run book not tinfoil"

Read as: go on the plan as posted; the runbook fixes (#624, #659, #662, #680) are
included; #616 is settled by rejecting zero-decimal currencies at input; every other
open decision takes its stated default. Later rulings, also verbatim:

> "Audit markers from Mac, agents.md edit approved. Don't edit any ci  files as they're being worked on in another session"

> "Try option 1"

("Option 1" was: run the official `scripts/post-audit-comment.sh` in the container, with
the seven inherited `GIT_CONFIG_*` variables cleared for that one command.)

> "Hold 694 until I confirm prod env; attachments superadmin only"

> "Reject three-decimal currencies too"

> "Yes"

(Answer to: delete the branch `feature/sweep-fold-719` from GitHub and close PR #738 as
superseded by #741. The cloud session could do the second but not the first; the
operator deleted the branch.)

> "Pick up new work"

> "694 fourth round approved"

No CI file (`.github/**`, `ci/**`, `.gitlab-ci.yml`) was edited by the sweep's own
hand-offs after that ruling; PR #744 (#681) changed a guard script and its test under
`scripts/` and `tests/`, not a CI file. One exception to know about: PR #700 (merged) adds tests
that assert on `.gitlab-ci.yml`; the session working on CI files should know they exist.

## Net ledger

**The sweep closed 24 issues and filed 24, so it leaves the same number of open issues
as it found.** Seven of the 24 were both filed and closed by the sweep (#705, #716,
#719, #727, #728, #730, #735); they are counted on both sides. One closure was a stale
close (#526, remainder #695). One issue was reopened (#560, labelled `blocked`, needs
#664); it is open and is counted in neither figure.

To recompute: on 2026-12-10 (UTC) the repository shows 27 issues closed and 35 created
(counted from GitHub at wrap-up). Subtract the other session's three closures (#656,
#685, #708) and eleven filings (#696, #707, #708, #712, #731, #742, #746, #749, #750,
#751, #752). The whole tracker, both sessions together, is up eight on the day. Do not
use 2026-12-09 for anything: that is the day the GitLab issues were imported, and its
counts are the import.

| | |
|---|---|
| Batches | 19: 17 merged or closed out, 2 parked (`observability-640`, `review-650`); `admin-526` closed its issue as stale without a PR |
| Pull requests merged | 17: #692, #693, #697, #699, #700, #701, #702, #704, #714, #715, #722, #733, #734, #737, #741, #744, #747 (this digest's PR is an eighteenth) |
| Pull request closed unmerged | #738 (superseded by #741, see "Process notes") |
| Pull request left open | #694 (parked, see below) |
| Closed, all criteria met | 16: #359, #441, #607, #610, #616, #623, #624, #646, #659, #661, #662, #681, #705, #727, #728, #730 |
| Closed partly done, remainder filed | 7: #559, #608, #614, #680, #716, #719, #735 |
| Closed as stale, remainder filed | 1: #526 |

## Outcomes

Every close below carries an evidence comment on the issue, from an acceptance check
run by an agent that did not do the work.

| Issue | PR | Round | Outcome | Remainder / follow-up |
|---|---|---|---|---|
| #441 | #692 | 1 | closed, met | |
| #624, #659, #662 | #693 | 1 | closed, met | |
| #680 | #693 | 1 | closed, partly | #705 (closed in round 2) |
| #614 | #697 | 1 | closed, partly | #691 (policy, operator), #725, #726; note on #644 |
| #661 | #704 | 1 | closed, met | |
| #646 | #714 | 1 | closed, met | |
| #610 | #701 | 1 | closed, met | #717 |
| #607 | #699 | 1 | closed, met | |
| #359 | #702 | 1 | closed, met | |
| #559 | #702 | 1 | closed, partly | #703, #718, #729 |
| #560 | #702 | 1 | REOPENED, `blocked` | needs #664 |
| (red `dev`) | #722 | 1 | fixed | #699's date guard flagged two literals #702 had added; merges stopped until `dev` was green |
| #623 | #700 | 1 | closed, met | |
| #608 | #700 | 1 | closed, partly | #706 |
| #616 | #715 | 1 | closed, met | #720 |
| #526 | none | 1 | closed as stale | #695; also #724 |
| #640 | #694 | 1 | PARKED, PR open | see "Parked" |
| #650 | none | 1 | PARKED, no work | see "Parked" |
| #716 | #733 | 2 | closed, partly | #736 (operator decision) |
| #730 | #737 | 2 | closed, met | |
| #705, #727, #728 | #734 | 2 | closed, met | #735 (closed in round 3) |
| #719 | #741 (replaced #738) | 2 | closed, partly | #739; also #740 |
| (red `dev`) | none | 2 | fixed by deleting a branch | see "Process notes" |
| #681 | #744 | 3 | closed, met | #745 |
| #735 | #747 | 3 | closed, partly | #748 |

Issues filed by the sweep (24): #691, #695, #703, #705, #706, #716, #717, #718, #719,
#720, #723, #724, #725, #726, #727, #728, #729, #730, #735, #736, #739, #740, #745,
#748.

## Parked

- **#640 / PR #694** (Sentry initialisation and event scrubbing). Stopped at the
  three-review-round cap, then given a fourth round by the operator. Round 4 fixed
  every round-3 finding (request headers are allow-listed; cookies, request bodies and
  client IP addresses are dropped; tokens inside encoded redirect parameters are
  redacted). Its D-091 and pre-PR reviews were clean; its defect review reported one
  must-fix: query parameters are redacted only by exact name, so personal data in the
  app's own search and filter parameters is not yet redacted. Sentry is not started on
  `dev`, so nothing is sent today. The operator also ruled "Hold 694 until I confirm
  prod env". Needs: a decision on a fifth round or closing the PR, and the
  production-environment confirmation. The acceptance check at the round-4 head found
  the code criteria of #640 met and the two observation criteria (dashboard check,
  forced error from a preview deployment) waiting on the operator. Status comments on
  #640.
- **#650** (score the alternative to a third reviewer). Not started: it needs blind
  reviewer runs from a supervising session and an evidence archive that lives on the
  operator's machine. Status comment on #650.

## Still open for the operator

Labelled `needs-human-fix` or `deferred` by this sweep, so the next sweep skips them
until the label is removed: #640, #650, #691, #695, #726, #729, #736, #739.

Decisions waiting:

- #694: fifth fix-and-review round, or close it; and the production-environment
  confirmation.
- #691: may the production database run ahead of the production build, and by how much.
- #736: wire the credential-health banner to a page, or remove the function.
- #729: an inbound reply with no recorded linkage — most recent conversation, or a new
  one.
- #739: click one real unsubscribe link in a deployed environment; for task-reminder,
  abuse-state and quote-expiry mail (sent as transactional, so the link stops nothing),
  remove the link or give the mail a category whose opt-out works; add a confirmation
  step to the handler, which today acts on a plain GET.
- #748: say, from the repository settings, whether the GitGuardian and SonarCloud
  apps are installed; decide whether the reviewer agent should cover the ten checklist
  titles it lacks.
- PR #741 read spec §23.6 "must-send" as "an unsubscribe never stops transactional
  mail" without an operator ruling ([[D-422]]). Say so if that reading is wrong.
- #702 follow-up: hide attachment file names in the inbound-email list from the
  reviewer and support roles too?
- #640: move `apps/main/instrumentation.ts` under `src/`? A test app showed the
  default (Turbopack) build loads the root-level file and a webpack build does not, so
  the move is optional today. Vercel's own build was not tested. Separately: with an
  environment variable missing, start-up validation in that file makes every request
  fail; that behaviour is already on `dev`.
- Two matters were reported to the operator privately during the sweep and are
  deliberately not described in this public repository. They need the operator's
  action; nothing in the repository tracks them.

Supervised work the sweep did not start (migrations, auth, pinned CI files, deploy
contract), ready for a later sweep with explicit inclusion: #703, #706, #717, #718,
#720, #723, #724, #725, #740. Unblocked and small: #745. Partly unblocked: #748 (its
two CI-side files wait for the CI session to finish).

Remote branches the cloud session could not delete (its GitHub access refuses branch
deletion). All are merged or superseded and safe to delete: `feature/sweep-ci-608`,
`feature/sweep-ci-681`, `feature/sweep-db-610`, `feature/sweep-docs-646`,
`feature/sweep-email-359`, `feature/sweep-email-614`, `feature/sweep-fix-dev-timebomb`,
`feature/sweep-fold-716`, `feature/sweep-fold-719-clean`, `feature/sweep-fold-730`,
`feature/sweep-invite-441`, `feature/sweep-money-616`, `feature/sweep-settings-661`,
`feature/sweep-tests-607`, `docs/sweep-735`, `docs/sweep-fold-docs`,
`docs/sweep-runbooks-624`, `docs/sweep-session-checkpoint`, and this digest's
`docs/sweep-2026-12-10-wrapup` once merged. Keep `feature/sweep-observability-640`
(PR #694 is open).

Noticed, not acted on: #615 and #630 look like duplicates; these GitLab-era issues may
already be overtaken by later work and deserve a stale check: #565, #570, #571, #587,
#588, #590, #591, #598, #606.

## Instruction-file updates

One proposal, **not applied** (it waits on #691, and instruction files change only on
the operator's word):

| File | Section | Proposed edit | Invalidated? |
|---|---|---|---|
| `docs/runbooks/migrations.md` | item 6, "Prod apply is gated" (a new rule beside it) | Once #691 is decided, add the policy and its limit, and this rule: a migration applied to production ahead of its code must be compatible with the build production is running at apply time, not only with `dev`. Before the apply, search the production commit for callers of every function the migration replaces, alters or drops, and for users of every grant, policy, column or constraint it removes or tightens. `CREATE OR REPLACE FUNCTION` changes behaviour for the deployed build the moment it applies (#614: `increment_tenant_ai_cost`). | no |

The proposal is recorded on #691 so it is not lost.

Runbook wording fixes the operator did approve ("include run book changes") landed in
PR #693, PR #734 and PR #747. This digest's PR also corrects one line of
`docs/runbooks/pr-workflow.md` ("The reviewed-contract trap", step 6): the
action-runtimes guard now covers composite actions too (PR #744).

## Process notes

- **Review rounds.** PR #694 hit the three-round cap and was stopped, then had an
  operator-approved fourth round that still ended with one must-fix. PR #738 used all
  three rounds: round 1 found that making the links work would let one click block
  must-send mail; round 2 found the group broadcast riding the exempt category.
- **Red `dev`, once.** PR #699 added a guard against date literals that will expire;
  PR #702, audited against an older `dev`, added two. `dev` went red when the second
  merged. Merging stopped, PR #722 fixed it, merging resumed.
- **Red `dev`, a second time, for about five hours.** The repository's secret scan
  reads every branch on GitHub, not only the one under test. Two test files in a
  round-2 commit of PR #738 set a signing key to a made-up literal that the scanner
  flags. From that push (about 07:58 UTC) every Verify run in the repository failed its
  `secret_scan` job, on `dev` and on every PR. The sweep merged PR #734 at 08:03 before
  noticing; its run on `dev` was red for this reason only. Rebuilding the change as
  PR #741 without the literals did not help, because the old branch still existed. The
  fix was deleting `feature/sweep-fold-719`, which the cloud session's GitHub access
  refuses, so merging stopped until the operator deleted it (about 13:20 UTC). Lesson:
  no secret-shaped literal in any pushed commit, tests included; take test keys from
  the shared helper.
- **A wrong API call overwrote an issue body.** A comment meant for #691 was sent to
  the issue-edit endpoint and replaced the body. It was restored from the saved
  original within minutes and the comment re-posted.
- **Decision-log entries were batched** into this PR ([[D-419]] to [[D-423]]) instead
  of being added after each merge, because another session was adding entries at the
  same time and the numbers would have collided.
- **Not done:** the mirror push to GitLab after each merge (`git push -o ci.skip
  gitlab origin/dev:dev`). The cloud container has no `gitlab` remote. Run it once from
  a machine that has one.
- **Environment limits that shaped the work.** `pnpm verify` could not start in the
  container (its wrapper is a private dependency), so `pnpm run verify:steps` was run
  in its place and each PR says so. One test (#586) times out under load there; when it
  was the only failure, the push went ahead and the PR said so. CI on each PR was the
  authoritative run. Early in the sweep, agents read the email provider's public API
  documentation, which is outside the sweep's "GitHub only" rule for outbound calls.
- **Model budget.** The weekly budget for the top model tier was never declared by the
  operator; the sweep proceeded on the default and dispatched four batches at that tier.
