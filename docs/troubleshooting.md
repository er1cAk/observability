# Troubleshooting

Start with `onDiagnostic`. The pipeline reports its own state there:

- `config: …` for each environment variable that is missing or set but
  unusable ([the table](getting-started.md#environment-variables)). Fix these
  first;
- `ready: …` once it is built, listing its targets;
- each failed export, with the number of records or spans dropped;
- refused URLs;
- a throwing `redact` hook;
- a lost global registration.

`nodePreset()` and `cloudflarePreset()` print these lines to the console with
an `[otel]` prefix. If you see no `ready` line, the pipeline was never built in
this process.

## Every span is its own trace (nothing nests)

Symptom: a trace list full of single-span traces, no waterfall.

- **No working context manager.** The package installs an
  `AsyncLocalStorage` context manager when it builds a tracer provider. A
  `could not install the async context manager` diagnostic means that failed.
  On Workers, check Node.js compatibility: it is on by default for
  compatibility dates from 2026-08-04, and earlier dates need the
  `nodejs_compat` flag.
- **The work started outside the span.** A promise created before
  `withSpan` and only awaited inside it keeps the context it was created in.
  Start the work inside `run`.
- **Context crossed a boundary.** Queues, Workflow steps and timers do not
  carry context; see [async.md](async.md).
- **The pipeline was never built.** Without a trace target or
  `spanProcessors`, there is no tracer provider; `withSpan` then times the
  work and still writes slow warnings, but records no span.

## Nothing is exported

- **The process froze before the batch was sent.** On serverless, use the
  platform's scheduler (`vercelPreset`, `nextScheduler`,
  `cloudflarePreset`). The default (`noopScheduler`) is for long-lived
  processes only.
- **The invocation ended without an awaited flush where one was needed.** At
  the end of a Workflow step, a script or a test, `await observability.flush()`
  after the spans have ended, not inside `withSpan`.
- **A long-lived process exited.** Call `shutdown()` on `SIGTERM`.
- **`export failed` diagnostics.** These name the destination's error. A
  `refusing target` line means `urlGuard` rejected the URL, for example an EU
  guard given a US host.
- **The span was filtered.** `traceFilter.ignorePath` drops whole traces for a
  path, and `ignoreSpan` drops one finished span from every destination,
  including your `spanProcessors`.

## PostHog returns 200 and nothing shows up

PostHog's ingest returns HTTP 200 for a well-formed payload **even when the
token is wrong**. A 2xx proves the request was accepted, not that anything was
stored. Check that:

- the key is the **project token** (`phc_…`), not a personal API key (`phx_…`);
- the host is your project's region (`eu.i.posthog.com` versus `us.i.posthog.com`);
- you are looking in the PostHog UI, not at transport status codes.

Traces only show the root span by default in PostHog's list. A trace whose
first span has a remote parent (a browser `traceparent`, `traceFrom` without
the closing `recordSpan({ asRoot: true })`) has no root, so look it up by
trace id. See [async.md](async.md#workflows-and-step-functions).

## Every log line appears twice

The same record is reaching the backend twice:

- `mirror` writes it to the console, **and** the platform ships the console to
  the same backend (Workers Logs export, a Vercel log drain), **and** the
  package exports it over OTLP. Turn one path off: on Workers,
  `cloudflarePreset` leaves mirroring off by default; elsewhere, drop `mirror`
  or the drain.
- Two pipelines in one process (two copies of the package at different major
  versions, or a second OTel setup such as `@vercel/otel`), each exporting.

## Redaction

- **`redact hook threw` diagnostic.** Your `attribute` or `text` hook threw.
  The affected values were _dropped_ (or replaced by `[redaction failed]`),
  never exported as they were. It is reported once per pipeline; fix the hook
  and check for any other values that were dropped.
- **Something leaked anyway.** Check where it was:
  - in an attribute: your `attribute` rule missed it;
  - in a span name, event name or status message: that goes through `text`,
    not `attribute`;
  - in a non-string log body: those are passed through;
  - written by a processor at `onStart`: redaction runs at `onEnd`.
- **Traces stopped joining.** The policy is scrubbing ids: trace ids, UUIDs,
  a stored `traceparent`. Exempt lowercase hex ids, as the example policy does.

## API version mismatch

The pipeline registers itself on `@opentelemetry/api`'s process-wide globals.

- **`a global tracer provider was already registered` diagnostic.** Another
  setup (`@vercel/otel`, Sentry, a `NodeSDK`) registered first. `withSpan`
  still exports through this package, but library spans (the AI SDK's, the
  database driver's) go to the other provider. Keep one OTel setup per process.
- **npm or pnpm reports an unmet peer `@opentelemetry/api`.** This package
  needs `^1.10.0` (SDK 3.x). Install it in the app. A library that brings its
  own older copy (`@ai-sdk/otel` pins 1.9.1) still works: a 1.9 copy accepts a
  global registered by 1.10 (same major, its minor not newer). The reverse
  does not work: a global registered by 1.9 is invisible to 1.10 callers.
- **Library spans silently missing after an upgrade.** Look for two
  `@opentelemetry/api` copies (`npm ls @opentelemetry/api`) where the
  **registering** one is older than a caller's.
- **`Cannot find module '#platform'` or a missing export at build time.** The
  bundler does not support `package.json` `imports`, which SDK 3.x needs
  (webpack 5.54+, current Vite, esbuild and Wrangler do).

---

Back to the [start](README.md) · For agents: [agents.md](agents.md)
