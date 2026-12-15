# Server side

The package runs on the server: Node 22.15+, and Cloudflare Workers with Node.js
compatibility. Every snippet here is an excerpt of a complete file under
[`examples/`](../examples), and `pnpm typecheck` compiles those files against
the package source, so the API they use cannot drift.

- [The pieces](#the-pieces) — logs, spans, errors, flushing
- [Node: Next.js](#node-nextjs) · [Node: plain server](#node-plain-http-server) ·
  [Vercel](#vercel) · [Cloudflare Workers](#cloudflare-workers)
- [Redaction](#redaction) · [Your own span processors](#your-own-span-processors)

How a browser, a queue or a Workflow joins the same trace is in
[client.md](client.md) and [async.md](async.md).

## The pieces

**One pipeline per process, configured in one module.** Every example below
spreads `observabilityOptions(env, serviceName)` from
[`examples/shared/observability.config.ts`](../examples/shared/observability.config.ts).
That module turns the environment into options: endpoints and keys through
`optionsFromEnv`, plus redaction, the log level and the PostHog LLM processor.
The runtime file adds only its preset. Set it up first:
[Getting started](getting-started.md). Call `createObservability` once, where the
process starts (`instrumentation.ts`, the server's entry module, or lazily
from `env` on Workers), and import the result everywhere else.

**Logs.** `createLogger(name, context?)` returns `debug`, `info` (alias
`log`), `warn` and `error`. The second argument is structured data. It is
flattened to attributes; objects are JSON-encoded and `null`/`undefined` are
dropped.

```ts
const log = observability.createLogger('readings');
log.info('reading not found', { reading_id: id });
log.error(error, { path: request.url }); // an Error: message, type and stack
```

Records below `logLevel` (default `info`) are not exported, but `mirror` still
receives them. A record written inside a span carries that span's trace and
span ids, so a backend can show the trace's logs.

**Spans.** `withSpan(name, run, options?)` runs `run` inside a span, ends it,
and returns `run`'s result. Spans opened inside nest under it, across `await`s,
including spans from libraries that use the global `trace.getTracer()` (the AI
SDK, database drivers).

```ts
return observability.withSpan(
  'readings.get',
  async (record) => {
    record(browserIdsFrom(request.headers)); // attributes known only mid-flight
    const reading = await observability.withSpan('db.readings.find', () => loadReading(id), {
      attributes: { 'db.system.name': 'postgresql' },
    });
    record({ 'app.reading.images': reading.images });
    return Response.json(reading);
  },
  { attributes: { 'app.reading.id': id } }
);
```

- A throw marks the span failed, records an `exception` event and rethrows.
  Pass `isExpected` for control flow that throws (a Next.js redirect).
- A span slower than `slowThresholdMs` (default 2 s) also writes a `warn` log
  record, so latency stays visible even if trace export breaks.
- `recordSpan(name, { startedAt, endedAt, … })` records work that already
  finished, such as a query observed when it settled.

**Errors.** `log.error(error)` exports the message, `error_type` and a
truncated `error_stack`, mirrors the Error object (so the console shows the
stack), and calls `onError` once per Error object. `onError` is where a vendor
error tracker goes. `captureError(error, context?, data?)` does the same from a
process-level handler.

**Flushing.** Self-flushing schedules a drain through
`scheduleBackgroundWork` whenever a record is written or a span ends. Pick the
scheduler for your platform: `nextScheduler`, `vercelScheduler`,
`cloudflareScheduler`, or the default for long-lived processes. Await
`flush()` where the caller must not move on before telemetry is out. It
resolves when everything is sent or after `flushTimeoutMs` (default 3 s), and
it never rejects. Call `shutdown()` when a long-lived process exits.

## Node: Next.js

Three files: the pipeline, `instrumentation.ts`, and code that uses them.
Variables go in `.env.local` locally and in your host's environment when
deployed.
Full files: [`examples/next/`](../examples/next).

```ts
// observability.ts
export const observability = createObservability({
  ...nodePreset(),
  scheduleBackgroundWork: nextScheduler, // after(): flush once the response is sent
  ...observabilityOptions(process.env, 'web'), // everything else, from the environment
  traceFilter: { ignorePath: (path) => path === '/api/health' },
});
```

```ts
// instrumentation.ts
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return; // not the edge runtime
  propagation.setGlobalPropagator(new W3CTraceContextPropagator()); // continue browser traces
  await import('./observability');
}
```

Next.js opens a span for each request itself, and your `withSpan` calls nest
under it. Next.js continues an incoming `traceparent` only through the
_global_ propagator, which is why `instrumentation.ts` registers one (it comes
from `@opentelemetry/core`). Route handlers can wrap themselves in
`withRouteTelemetry(observability, handler)` as an explicit flush backstop.

## Node: plain HTTP server

A long-lived process needs no scheduler. Continue the caller's trace from the
`traceparent` header, and drain on exit. Full file:
[`examples/node/server.ts`](../examples/node/server.ts).

```ts
const server = createServer((request, response) => {
  const traceparent = request.headers.traceparent;
  void continueTrace(typeof traceparent === 'string' ? traceparent : undefined, () =>
    observability.withSpan(`${request.method} ${path}`, async (record) => {
      /* … */
    })
  );
});

process.on('SIGTERM', () => {
  server.close();
  void observability.shutdown().finally(() => process.exit(0));
});
```

`continueTrace` and `traceparentOf` are about 30 lines in
[`examples/shared/trace-context.ts`](../examples/shared/trace-context.ts).
Copy them into your app; the package leaves this glue to you because where a
`traceparent` travels is your app's business. They need
`@opentelemetry/core` (`npm i @opentelemetry/core`).

## Vercel

`vercelPreset()` brings `waitUntil` scheduling, `VERCEL_ENV` as the
environment, the commit SHA as the version, and a log level of `debug` on
previews and `info` in production. Full file:
[`examples/vercel/api-readings.ts`](../examples/vercel/api-readings.ts).

```ts
const observability = createObservability({
  ...nodePreset(),
  ...vercelPreset(),
  ...observabilityOptions(process.env, 'readings-api'), // after the preset: OTEL_* wins
});

export async function GET(request: Request): Promise<Response> {
  return continueTrace(request.headers.get('traceparent'), () =>
    observability.withSpan('readings.list', async (record) => {
      record(browserIdsFrom(request.headers));
      return Response.json([]);
    })
  );
}
```

For a Next.js app on Vercel, use the Next.js setup above with `vercelPreset()`
in place of the `scheduleBackgroundWork` line. Set the variables under
Project → Settings → Environment Variables, separately for Production and
Preview, so previews do not export into the production project.

## Cloudflare Workers

Requirements: Node.js compatibility (on by default for compatibility dates
from 2026-08-04; on earlier dates, add `nodejs_compat` to
`compatibility_flags`). It provides the `AsyncLocalStorage` that span
nesting needs. Full files:
[`examples/cloudflare/`](../examples/cloudflare).

**One pipeline per isolate, one scheduler for every request.** Bindings exist
only inside an invocation, so the pipeline is built on first use. A Worker's
`ExecutionContext` arrives per invocation, so `cloudflareScheduler` does not
capture one. Instead it uses the runtime's `waitUntil` import from
`cloudflare:workers`, which applies to whichever invocation is running when it
is called.

Variables and secrets are bindings: non-secret values under `vars` in
`wrangler.jsonc`, secrets with `wrangler secret put OTEL_EXPORTER_OTLP_HEADERS`,
and `.dev.vars` for `wrangler dev`
([template](../examples/cloudflare/.dev.vars.example)).

```ts
let observability: Observability | undefined;

export const getObservability = (env: Env): Observability =>
  (observability ??= createObservability({
    ...cloudflarePreset({ versionMetadata: env.CF_VERSION_METADATA }),
    ...observabilityOptions(env, 'jobs'), // bindings: vars and secrets, read per isolate
  }));
```

**Every handler goes through `flushAfter`.** It hands one full flush to
`ctx.waitUntil` once the handler has finished. Self-flushing schedules a drain
when the first span ends. But an isolate serves requests concurrently and
that drain is shared, so a request can end while another request's drain is
in flight, and its last spans can miss it.

```ts
export default {
  fetch: (request, env, ctx) =>
    flushAfter(getObservability(env), ctx, () =>
      continueTrace(request.headers.get('traceparent'), () =>
        getObservability(env).withSpan('readings.submit', async () => {
          /* … */
        })
      )
    ),
  queue: (batch, env, ctx) => flushAfter(getObservability(env), ctx, () => consume(batch, env)),
  scheduled: (controller, env, ctx) => flushAfter(getObservability(env), ctx, () => sweep(env)),
} satisfies ExportedHandler<Env, ReadingJob>;
```

**Workflows** need an _awaited_ flush inside each step, after the step's span
has ended. A Workflow can restart mid-run. Completed steps then return their
stored result without running their body, so a span still queued when
`step.do` returned is never sent.

```ts
const draft = await step.do('draft', async () => {
  const result = await obs.withSpan('reading.draft', () => callModel(id), {
    traceFrom: event.instanceId, // every step joins one trace derived from the instance id
  });
  await obs.flush(); // after withSpan, not inside it
  return result;
});
```

Flushing _inside_ `withSpan` sends everything except that span, which has not
ended yet. [async.md](async.md#workflows-and-step-functions) covers
`traceFrom` versus a carried `traceparent`, and the root span.

`cloudflarePreset` leaves console mirroring off. Workers Logs captures
`console` on its own, and when Cloudflare also exports those logs to the
backend this package exports to, every record arrives twice. Pass
`mirrorToConsole: true` to see records in `wrangler tail`.

## Redaction

`redact` rewrites every finished span and every log record before any
exporter, or any processor you add, receives it. There is no path out that
skips it.

```ts
export const redact: Redaction = {
  // Every attribute on spans, span events, span links and log records. Return undefined to drop it.
  attribute: (key, value) => {
    if (CONTENT.some((pattern) => pattern.test(key))) return undefined;
    if (typeof value === 'string') return scrub(value);
    if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? scrub(v) : v));
    return value;
  },
  // Text that is not an attribute: span and event names, status messages, string log bodies.
  text: scrub,
};
```

The example policy lives in
[`examples/shared/redaction.ts`](../examples/shared/redaction.ts), with tests.
It drops content attributes by key (prompts, model output, bodies, query
strings) and scrubs values: emails, URL query strings, and mixed-case token
runs. Lowercase hex ids (trace ids, UUIDs, a `traceparent`) are left alone on
purpose, because traces stop being joinable once those are scrubbed.

There are two hooks rather than one "rewrite this span" callback because the
hard part of redaction is coverage. A span carries text in six places, and the
one most often missed is the error: `recordException` puts the message and
stack trace on the `exception` **event's** attributes, and the status message
repeats the message. Both hooks reach all of them.

- **It fails closed.** A hook that throws drops the attribute (or replaces the
  text with `[redaction failed]`) and reports once through `onDiagnostic`.
- **Spans are rewritten as views.** The SDK's span object stays as recorded,
  and exporters and processors receive a view with the redacted fields. So a
  processor that keys state on the span object between `onStart` and `onEnd`
  sees a different object at `onEnd`. PostHog's processor with `client` is one
  example: its per-request context is not attached when `redact` is on.
- **`onStart` sees the live span**, unredacted, because it is still being
  written. Exporters read spans at `onEnd` only.
- A non-string log body (from another emitter; this package's logger only
  writes strings) is passed through.

## Your own span processors

`spanProcessors` adds processors inside the pipeline, next to the package's
OTLP exporters. PostHog's LLM analytics (`@posthog/ai/otel`) is the usual
reason. Every finished span takes one path:

```
traceFilter.ignoreSpan → redact → [ OTLP exporters…, spanProcessors… ]
```

- A span the filter drops goes **nowhere**, your processors included.
- Your processors receive the **redacted** span.
- They come after the package's exporters, and one that throws does not cost
  the others their span.
- They are **flushed with the pipeline**, by self-flushing and by `flush()`.
- Processors alone are enough to build a tracer provider; no `traces`
  exporter target is required.

`PostHogSpanProcessor` exports only AI spans: those whose name or attribute
keys start with `gen_ai.`, `llm.`, `ai.` or `traceloop.`. It sends them to
`/i/v0/ai/otel`. The AI SDK's spans reach it once telemetry is on in the AI
SDK call, because they go through the global tracer provider this package
registers.

---

Next: [Client side](client.md), on how the browser joins these traces.
