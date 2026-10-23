# Temporary Development Security Backport

Prepared locally on 2026-10-06 and refreshed on 2026-10-22. Not deployed. The
remaining local patch does not claim to be an official upstream release or
change the registry-based audit result.

## Scope And Sources

- `braces@3.0.3`: bounds parsed braces/parentheses and recursive AST walkers to
  100 nesting levels. Escaped, quoted, and bracketed literal delimiters are not
  counted by the parser. This implements the depth-bound mitigation recommended
  in [micromatch/braces#70](https://github.com/micromatch/braces/issues/70) for
  [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm).

`braces` enters through Netlify development/build tooling, not the production
dependency tree. Netlify CLI, image processing, function bundling, and glob
matching remain in the dependency tree. Only excessive brace/parenthesis nesting
is deliberately rejected.

The vulnerable `node-forge@1.4.0` and `follow-redirects@1.16.0` copies were
removed by a compatible lockfile repair on 2026-10-22. A regression check keeps
the vulnerable `node-forge` version out of future lockfiles.

The TOML advisories affecting Netlify's development tooling are addressed with
a scoped `toml@5.0.1` override, the upstream patched release. This override is
kept within the Netlify CLI dependency subtree and is parsed against the local
`netlify.toml` during validation.

## Installation And Verification

`npm ci` runs `scripts/dependency-backports.mjs` via `postinstall`. The installer
checks exact package versions and complete before/after SHA-256 source hashes,
validates every locked copy before writing, and is idempotent. Unknown bytes or
version drift fail installation instead of receiving an unchecked patch.
Production-only installs may omit these development dependencies; any copy that
is still installed must pass the same verification.

Run `npm run security:verify-backports` to verify without writing. CI runs that
check explicitly, in addition to the existing tests and full/production audits.
Skipping install scripts does not silently qualify the dependencies as patched.

Regression tests cover recursive strings and hand-built/cyclic ASTs, glob/range
compatibility, IPX image behavior, and the absence of vulnerable
`node-forge@1.4.0` from the lockfile. The former `listhen` HTTPS helper test was
removed because the compatible Netlify dependency graph no longer contains
`listhen`; it did not exercise the application or Netlify CLI runtime.

## Release Gate And Removal

`npm audit` examines registry versions rather than these installed source patches.
It continues to report the upstream `braces` advisory and affected parent
packages. The full-audit CI gate remains unchanged and blocks release.
Do not report a clean full audit, suppress the advisories, relabel versions, or
deploy on the strength of these tests alone.

When a compatible official `braces` fix ships, update the dependencies/lockfile,
remove its backport descriptors, and retain the behavioral regressions. Remove
the installer, lifecycle hook, and dedicated CI hash check when no backports remain.
Re-run a clean install, full test suite, lint/typecheck, calculator audits, build,
Netlify function bundling, and both dependency audits before requesting deployment.

## Initial Local Validation On 2026-10-06

- Node 22.23.2 / npm 10.9.8 clean development install: all five files patched;
  subsequent read-only verification: five verified, zero rewrites.
- Separate clean production-only install: 194 packages, no development patches
  required, production audit reports zero vulnerabilities.
- Lint, typecheck, calculator-data audit, and duplicate-charge audit pass.
- All 23 test files / 216 tests pass, including 36 new backport/integration tests.
  Before patching, 17 attack/guard cases failed while nine compatibility cases passed.
- Actual local HTTPS certificate generation/request and IPX resize return HTTP
  200; image dimensions/format, forbidden remote images, and method checks pass.
- Build passes; all 824 frontend files are byte-identical before/after these
  backports. Aggregate SHA-256 over sorted relative paths, NUL separators, and
  file contents: `5645d2d22cb649f458c53863c72b5d05ba716a2f0bc6a9972c67747477efce28`.
- All 14 Netlify function ZIP bundles build locally.
- Full audit at that time exited 1 with 15 high affected-package entries.
- No push, pull request, merge, or deployment was performed for this work.

## Current Local Validation On 2026-10-23

- Compatible `npm audit fix --ignore-scripts` removed the vulnerable
  `follow-redirects@1.16.0` and `node-forge@1.4.0` copies without changing
  `package.json`. The `braces@3.0.3` patch remains.
- Full audit reports 11 high findings in the Netlify/`braces` dependency chain;
  npm's suggested forced resolution downgrades `netlify-cli` to `2.13.1` and was
  not applied. Production-only audit reports zero vulnerabilities.
- The TOML advisory findings are resolved by the `toml@5.0.1` override; the
  full audit still reports 11 high findings in the Netlify/`braces` dependency
  chain. npm's suggested forced resolution downgrades `netlify-cli` to
  `2.13.1` and was not applied. Production-only audit reports zero
  vulnerabilities.
- All 211 tests, lint, typecheck, production build, Netlify TOML parse, and
  backport verification pass after the repair.
