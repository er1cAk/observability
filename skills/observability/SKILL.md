---
name: observability
description: Instrument a service with @er1c/observability (OpenTelemetry logs and traces over OTLP) — one config module read from OTEL_* environment variables, setup per runtime (Node, Next.js, Vercel, Cloudflare Workers and Workflows), where spans go, attribute names, redaction, flush points, carrying a trace across queues and workflows, and tests. Use when adding or fixing tracing, logging, OpenTelemetry/OTel, spans, or LLM/AI observability in a service, job or worker, or when sending traces to PostHog.
when_to_use: For example "add tracing to this worker", "configure OTel export via env vars", "instrument the API", "log this properly", "why don't my spans nest", "nothing shows up in PostHog", "send AI SDK spans to PostHog LLM analytics", "trace the queue consumer".
---

# Instrumenting with @er1c/observability

A decision guide and checklist. Full docs, with complete examples:
`node_modules/@er1c/observability/docs/` (start with `getting-started.md`,
then `server.md`, `client.md`, `async.md`, `troubleshooting.md`), or
https://github.com/er1cAk/observability/tree/main/docs. Read the section for
the runtime you are touching before writing code; do not guess the API.

## 1. Setup — once per process

- Install `@er1c/observability` and `@opentelemetry/api` (`^1.10.0`, a peer).
  Add `@opentelemetry/core` only if you carry a `traceparent` (step 5).
- **One configuration module** (e.g. `src/observability.ts`) builds every
  option and calls `createObservability` once per process. Everything else
  imports it. Never create a pipeline per request, per route, or in library
  code.
- **Configuration comes from the environment, never from literals.** In that
  module, spread `optionsFromEnv(process.env, { serviceName })` on Node, or
  `optionsFromEnv(env, …)` with the Workers bindings, **after** the preset.
  Endpoint, headers (the key), service name, version, environment and sampler
  then come from the standard `OTEL_*` variables. No `phc_…` key, PostHog
  host, collector URL or endpoint path in code. App-specific values (log
  level, LLM processor token) are read from the same `env` in the same module.
- **Secrets live in the platform's store**: Vercel environment variables,
  `wrangler secret put` (and `.dev.vars` locally), or a secrets manager.
  Commit `.env.example` / `.dev.vars.example`, never the filled-in file. The
  `phc_` project token is send-only, but it is still configuration: it differs
  per environment and gets rotated.
- **Fail loudly.** Keep `onDiagnostic` wired (presets do it). `optionsFromEnv`
  reports missing or malformed variables as `config: …` errors at startup.
  Turn export off explicitly (`OTEL_SDK_DISABLED=true`, or
  `OTEL_<SIGNAL>_EXPORTER=none`), never by leaving variables empty.
- Pick the setup for the runtime:

| Runtime                  | Config                                                                                                                                      | Flush                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Next.js (self-hosted)    | `nodePreset()` + `scheduleBackgroundWork: nextScheduler`; import it from `instrumentation.ts` `register()` when `NEXT_RUNTIME === 'nodejs'` | automatic; `withRouteTelemetry` optional                      |
| Vercel                   | `nodePreset()` + `vercelPreset()`                                                                                                           | automatic (`waitUntil`)                                       |
| Plain Node server        | `nodePreset()`                                                                                                                              | `shutdown()` on SIGTERM                                       |
| Cloudflare Workers       | `cloudflarePreset({ versionMetadata, environment })`; build lazily from `env` (`obs ??= createObservability(...)`)                          | wrap every handler in `flushAfter(obs, ctx, …)`               |
| Workflow / step function | as Workers                                                                                                                                  | `await obs.flush()` inside each step, **after** its spans end |
| Script, test             | —                                                                                                                                           | `await obs.flush()` or `shutdown()` before exit               |

- PostHog: `OTEL_EXPORTER_OTLP_ENDPOINT=https://<region>.i.posthog.com/i` and
  `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<phc_ token>`.
- Per environment: development without a backend sets `OTEL_SDK_DISABLED=true`
  (the console mirror still prints); preview gets its own project or
  `deployment.environment.name`; production exports, optionally sampled with
  `OTEL_TRACES_SAMPLER`.

## 2. Where spans go — boundaries, not everywhere

Create a span for:

- each inbound unit of work: request handler, queue message, Workflow step, cron run;
- each outbound call worth timing: database repository method, storage, email, HTTP to another service, LLM call (the AI SDK makes its own when telemetry is on);
- a business step a person would name when debugging ("reading.draft").

Do not create spans for pure functions, loops over items (put a count on the parent instead), getters, or code that never awaits anything.
Use `withSpan(name, async (record) => …, { attributes })`. Call `record({...})` for values known only mid-flight. For work already finished (a settled query), use `recordSpan(name, { startedAt, endedAt })`.

Names: `<area>.<action>` in lowercase (`readings.submit`, `db.readings.find`). Names must be low-cardinality: never put ids or user input in a name; ids go in attributes.

## 3. Attributes

- Use OpenTelemetry semantic conventions where one exists: `http.request.method`, `http.route`, `url.path`, `db.system.name`, `messaging.message.id`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `code.function.name`.
- Put your own in one app namespace: `app.reading.id`, `app.reading.images`.
- Record ids, counts, categories, durations and outcomes. Never record content: request or response bodies, prompts, model output, free text, credentials, tokens, emails.
- PostHog browser ids go in as `sessionId` and `posthogDistinctId` (from the `X-POSTHOG-SESSION-ID` / `X-POSTHOG-DISTINCT-ID` headers), and only on the request's span.
- Logs: `createLogger('<area>')`, then `.info(message, data)`. Keep the message constant and put variables in `data`. Use `log.error(error)` with the Error object, not `String(error)`.

## 4. Redaction — required whenever spans or logs can carry user data

- Configure `redact: { attribute(key, value, site), text(value) }` once in `createObservability`. It runs on every span (name, attributes, events including `exception.*`, links, status) and every log record, before any exporter or `spanProcessors`.
- `attribute`: drop content keys by pattern (return `undefined`), scrub string values. `text`: scrub names, status messages and log bodies.
- Keep lowercase hex ids (trace ids, UUIDs, `traceparent`) intact, or traces stop joining.
- Hooks must not throw: a throw drops the value and reports once.
- Add a test that a realistic leak (token in a URL, email in an error message) does not come out (step 7).

## 5. Crossing async boundaries

- Queue or another service: take `traceparentOf()` **inside** the sending span and put it in the message. The consumer wraps each message in `continueTrace(message.traceparent, () => obs.withSpan(...))`. Copy both helpers from `examples/shared/trace-context.ts`.
- Workflow or step function that re-runs from the top: `withSpan(name, fn, { traceFrom: instanceId })` in every step (the instance id must be a UUID). Close with `recordSpan(name, { traceFrom, asRoot: true, startedAt, endedAt })` in a final step, with `startedAt` taken from a step result. Carry a `traceparent` in the params instead only when the run must appear inside the request's trace.
- Cron: one span per run, no derived id; fan-out carries `traceparentOf()`.
- Browser → server: the package does not run in the browser. Session ids come from posthog-js `tracing_headers`. A `traceparent` needs a fetch wrapper (`examples/browser/traced-fetch.ts`). On Next.js, register `W3CTraceContextPropagator` globally in `instrumentation.ts`.

## 6. LLM spans

- Turn on the AI SDK's telemetry for the call. Its spans nest under the active span through the global tracer provider this package registers.
- For PostHog LLM analytics: `spanProcessors: [new PostHogSpanProcessor({ projectToken, host, privacyMode: true })]`. It receives redacted spans and is flushed with the pipeline. Do not flush it separately, and do not register a second tracer provider.

## 7. Testing

- Use an in-memory exporter through the real pipeline:
  `createObservability({ serviceName: 'test', exporters: [], spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })], redact })`, with both from `@opentelemetry/sdk-trace`.
- Assert what matters: the parent/child relationship (`parentSpanContext?.spanId`), an error span's status and `exception` event, that the redacted output contains no secret, and that a queue consumer shares the producer's trace id.
- Between tests: `await obs.shutdown()`, then `trace.disable()` from `@opentelemetry/api`. The global accepts one registration per process.

## Do not

- Do not create a pipeline per request, or call `createObservability` in library code.
- Do not write a key, host, endpoint or service URL in code, including examples, tests that hit a network, or a "temporary" fallback (`?? 'https://…'`). Read it from env or bindings in the one config module.
- Do not spread a preset after `optionsFromEnv`: the preset's guesses would override explicit variables.
- Do not silence `onDiagnostic` in production, or make export "off" by leaving variables empty.
- Do not import the package in browser code.
- Do not register another OTel setup (`@vercel/otel`, `NodeSDK`, a second provider) in the same process.
- Do not flush inside `withSpan` expecting that span to be sent: it has not ended yet.
- Do not use `noopScheduler` on serverless, or omit `flushAfter` on Workers.
- Do not put ids or user input in span names, or record content in attributes.
- Do not catch and swallow errors just to keep a span green. Let `withSpan` record the failure and rethrow; use `isExpected` for control-flow throws.
- Do not add spans to satisfy coverage. Every span should answer a question someone will ask.

## Done when

- [ ] One configuration module creates the one pipeline, with the right preset or scheduler.
- [ ] All configuration is read from env or bindings (`optionsFromEnv` and app variables). `grep` finds no `phc_`, PostHog host or endpoint URL in code, and `.env.example` documents every variable.
- [ ] Secrets are in the platform's secret store; the filled-in env files are gitignored.
- [ ] Startup prints `ready: …` and no `config: …` errors in every deployed environment.
- [ ] Every inbound boundary has a span, and serverless handlers flush (scheduler, `flushAfter`, or an awaited `flush` in steps).
- [ ] Outbound calls are child spans with semantic-convention attributes.
- [ ] `redact` is configured, and a test proves a realistic secret does not leave.
- [ ] Queue, Workflow and cron hops keep the trace, as described in step 5.
- [ ] No `export failed` after the first requests.
- [ ] Spans arrive in the backend (for PostHog: checked in the UI, not by HTTP status).
