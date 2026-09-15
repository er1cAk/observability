# Changelog

## 1.0.1

### Fixed

- **`adapters/next` could not be imported outside a bundler.** It imported
  `after` from the bare specifier `next/server`, and `next` ships no `exports`
  map — so Node's ESM resolver cannot resolve it, because extension guessing
  applies only to relative paths. Inside a bundler it resolved either way, which
  is why this survived while the package was consumed as TypeScript source: the
  host's bundler did the work. Published as ESM it broke the moment anything
  imported the adapter *unbundled* — a consumer's unit tests, a script, a
  standalone worker. Now imported as `next/server.js`, which resolves under both.

### Added

- `repository`, `bugs` and `homepage`. 1.0.0 shipped without them because the
  package still lived in a private monorepo, so npm had no source to link to. It
  now has its own public repository at
  [er1cAk/observability](https://github.com/er1cAk/observability).

## 1.0.0

First public release.

An OpenTelemetry pipeline for logs and traces whose batched export survives a
serverless freeze, with every vendor and platform concern behind a seam.

### Included

- `createObservability` — logs (`createLogger`) and traces (`withSpan`,
  `recordSpan`) over OTLP/HTTP.
- **Self-flushing processors.** Batched telemetry drains through the host's
  background-work mechanism instead of relying on a timer that a frozen process
  never runs.
- **Seams for everything host-shaped**: `exporters`, `scheduleBackgroundWork`,
  `mirror`, `onDiagnostic`, `onError`, `onFlush`, `urlGuard`, `traceFilter`.
- **Adapters**: `adapters/vercel` (`waitUntil`), `adapters/next` (`after`),
  `adapters/noop`.
- **Presets**: `presets/node`, `presets/vercel`, `presets/posthog`.
- **Derived trace identity** (`trace-ids`) for work re-entered across process
  invocations, where ambient context cannot survive.
- **Trace volume control** (`traceFilter`) — drop a whole trace by request path,
  or a single span by any predicate.
- Dual ESM/CJS build with per-format declarations, verified by `publint` and
  `arethetypeswrong`.

### Deliberate boundaries

- **Metrics are not implemented.** `ExporterTarget.signal` accepts `logs` and
  `traces` only, so a metrics target is a compile error rather than a silent
  no-op. Re-adding it later is a minor release.
- **Node 20+ only.** Trace context nesting requires `async_hooks`, which edge,
  workerd and browser runtimes do not provide. Asserted in the portability test
  rather than left to convention.
- **One pipeline per process.** Providers are registered globally, as OTel
  intends.
