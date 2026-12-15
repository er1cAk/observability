# Changelog

## 2.0.0

Moves to the OpenTelemetry JS SDK 3.x, adds Cloudflare Workers support, and
gives the host two new seams: its own span processors, and redaction applied
before anything leaves the process. The package's own API is unchanged; see
"Upgrading from 1.x" in the README.

### Breaking

- **OpenTelemetry JS SDK 3.x.** `@opentelemetry/sdk-trace` 3.x replaces
  `@opentelemetry/sdk-trace-base`, `@opentelemetry/sdk-logs` moves to 3.x, the
  OTLP exporters to 0.302, and `@opentelemetry/api-logs` is gone — the logs API
  now ships in `@opentelemetry/api`. Types such as `ReadableSpan` (for a
  `traceFilter.ignoreSpan` predicate) are imported from
  `@opentelemetry/sdk-trace`.

  Why now rather than later: the SDK 2.x packages declare a peer dependency on
  `@opentelemetry/api` **below 1.10**, and SDK 3.x requires 1.10. So 1.x of this
  package could not be installed next to an app that had moved to API 1.10, and
  that set grows with every library that moves. 2.x stays supported upstream
  for a year from 3.0, which would only have postponed the same change.

- **`@opentelemetry/api` is a peer dependency (`^1.10.0`)**, no longer a
  dependency. The pipeline registers itself on the API's process-wide globals,
  so it has to be the host's copy; a dependency could resolve to a private one
  that the host's libraries never see.
- **Node 22.15+**, the SDK 3.x floor. Node 20 is end-of-life.
- **Bundlers must support `package.json` `imports`.** The SDK picks its Node or
  non-Node build through `#platform` (webpack 5.54+, current Vite, esbuild,
  Wrangler). See the SDK's 3.x migration guide.
- The provider registry key moves to `@er1c/observability:v2`, as the major
  version requires, so a 1.x and a 2.x copy in one process stay apart.

### Added

- **`spanProcessors`** — the host's own processors, inside the pipeline: they
  receive spans after `traceFilter.ignoreSpan` and after redaction, after the
  package's exporters, and are drained by self-flushing and by `flush()`.
  Built for PostHog's LLM analytics processor (`@posthog/ai/otel`), and tested
  against it. Processors alone are enough to build a tracer provider.
- **`redact`** — `attribute` and `text` hooks applied to every finished span
  (name, attributes, event names and attributes including `exception.message`
  and `exception.stacktrace`, link attributes, status message) and every log
  record (string body, attributes) before any exporter or added processor
  receives it. Fails closed: a throwing hook drops the value and reports once.
- **Cloudflare Workers.** `adapters/cloudflare` (`cloudflareScheduler`, on the
  runtime's `waitUntil` import, so one scheduler serves an isolate-global
  pipeline; `flushAfter(observability, ctx, run)` as the end-of-invocation
  backstop) and `presets/cloudflare` (version from the version metadata
  binding; console mirroring off by default, since Workers Logs captures
  `console` already). Tested in workerd: nested spans, logs and traces over
  `fetch` to a local OTLP collector, export after the response, a queue
  consumer, and a Workflow whose steps flush before returning and share one
  trace derived from the instance id.
- The README documents `flush()` as the awaited flush, and the Workflow step
  pattern with `traceFrom`.
- **`optionsFromEnv(env, { serviceName })`**: pipeline options from the
  standard OpenTelemetry variables: `OTEL_EXPORTER_OTLP_ENDPOINT`, `…_HEADERS`
  and `…_PROTOCOL` (and their `_TRACES_` / `_LOGS_` forms),
  `OTEL_TRACES_EXPORTER` / `OTEL_LOGS_EXPORTER`, `OTEL_SERVICE_NAME`,
  `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_TRACES_SAMPLER` (and `_ARG`), and
  `OTEL_SDK_DISABLED`. It takes `process.env` or a Workers `env` (bindings
  that are not strings are ignored) and never reads `process.env` on its own.
  Values that are set but unusable, and a missing endpoint, come back as
  `configErrors`.
- **`configErrors`**: reported through `onDiagnostic` as errors when the
  pipeline starts, so a misconfiguration is heard at startup.
- **`sampler`**: decides whether a new trace is recorded (for example
  `TraceIdRatioBasedSampler`). Child spans follow their parent, and
  `traceFilter.ignorePath` is applied first.
- **Usage docs** in `docs/`, in reading order from `docs/README.md`: getting
  started (one configuration module, an environment-variable table, secrets
  per platform, per-environment settings, verification), server side
  (Next.js, Node, Vercel, Workers), client side (what the browser can send and
  how the server continues it, consent), async boundaries (queues, Workflows,
  cron), troubleshooting. The examples they quote live in `examples/` and are
  type-checked.
- **Guidance for coding agents**: a Claude Code skill
  (`skills/observability`), a read-only review agent
  (`agents/observability-reviewer.md`) and `AGENTS.md`. The repository is a
  Claude Code plugin marketplace, and the npm package ships the skill, the
  agent and the docs.
- A diagnostic when another global tracer provider was registered first — spans
  that libraries emit would otherwise go elsewhere without a word.

### Fixed

- `flush()` left its timeout timer running after it resolved, which held a
  Node process open for up to `flushTimeoutMs` after its last line. It also
  now passes the same budget to the providers' `forceFlush`.

## 1.0.2

### Fixed

- **`ATTR_DEPLOYMENT_ENVIRONMENT_NAME` was imported from the stable entry
  point, where it does not exist for most of the supported range.** It reached
  the root export of `@opentelemetry/semantic-conventions` only in 1.43; this
  package declares `^1.39.0`, and on 1.40 the symbol lives solely under
  `/incubating`. Development here resolved 1.43, so it built locally and
  nowhere else — a consumer that resolved 1.40 got a package that died at
  import, identically under Turbopack (`Export
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME doesn't exist in target module`) and Vitest
  (`Named export 'ATTR_DEPLOYMENT_ENVIRONMENT_NAME' not found`). Now imported
  from `@opentelemetry/semantic-conventions/incubating`, which is a superset of
  the root across the whole range; the three stable attributes stay on the root
  entry point.

### Changed

- **The package now develops against the FLOOR of its declared range.** A pnpm
  override pins `@opentelemetry/semantic-conventions` to `1.39.0` for this
  repository's own installs, so `typecheck` — which `prepublishOnly` runs —
  exercises the oldest version a consumer may resolve. The bug above was
  invisible precisely because local development sat at the newest. The override
  governs this repository only; `pnpm.overrides` does not apply when the
  package is installed as a dependency.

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
