# Guarded braces

This private dependency is a fork of `braces` 3.0.3, not an upstream patched
release. `UPSTREAM.json` identifies the exact source commit, npm integrity, MIT
license, and original runtime hashes. It is consumed through the version-qualified
`braces@3` local file override and must never be published to a registry.

GHSA-vfj7-8cjw-p6xm describes recursive tree walkers overflowing the stack on
nested patterns within the existing character limit. The parser now limits both
brace and parenthesis nesting to 100 containers before constructing the next
node. The compile, expand, and stringify modules independently validate direct
AST child and parent graphs using an iterative traversal, rejecting cycles,
excessive depth, and more than 20,002 visited nodes. Caller options cannot raise
these limits. Violations throw `SyntaxError` with code
`ERR_BRACES_RESOURCE_LIMIT`, following the parser's existing rejection contract.

Normal inputs retain upstream behavior. Inputs above these resource bounds are
intentionally rejected, including manually supplied ASTs that upstream might
accept or traverse indefinitely. The existing character and range limits remain
in effect. This patch addresses recursive AST resource exhaustion; it does not
promise that arbitrary glob expressions are inexpensive for a regular-expression
engine or remove the need to validate untrusted glob input.

The full upstream test corpus, differential API cases, actual micromatch and
fast-glob consumers, and production-guard rollback tests validate the change.
The dependency audit is necessary but cannot prove this patch: a cosmetic rename
would also change advisory matching while leaving the vulnerability intact.
