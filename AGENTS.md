# AGENTS.md

## Using this package in another codebase

When you instrument a service with `@er1c/observability` (adding tracing,
logging or OpenTelemetry, or fixing missing or leaking telemetry), follow
[`skills/observability/SKILL.md`](skills/observability/SKILL.md). It is the
checklist. The details and complete examples are in [`docs/`](docs). To
review an implementation, apply
[`agents/observability-reviewer.md`](agents/observability-reviewer.md).

From a consuming repository, the same files are at
`node_modules/@er1c/observability/{skills,agents,docs}/`.

## Working on this repository

- `pnpm typecheck` type-checks the package, the workerd tests and every file
  in `examples/`. `pnpm test` runs the Node suite, then the workerd suite.
- The docs quote `examples/`. Change an example and its doc together; the
  type-check catches API drift, not prose drift.
- Comments explain why, not what. Match the tone of the existing ones.
- Prettier settings: `--single-quote --print-width 100 --trailing-comma es5`.
- Releases are manual: a CHANGELOG entry and a `chore(release): x.y.z`
  commit. `prepublishOnly` runs typecheck, test and build.
