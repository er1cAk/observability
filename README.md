# @er1c/observability

An OpenTelemetry pipeline for **logs and traces** that survives serverless.

Wiring OTel by hand is not hard. Getting batched telemetry out of a function that
freezes the moment it responds is, and that is what this package exists for. Every
vendor and platform concern is a parameter, so the core knows nothing about your
host, your exporter, or your cloud.

```bash
npm i @er1c/observability @opentelemetry/api
```

`@opentelemetry/api` is a peer dependency: the pipeline registers itself on
the API's globals, so it must be your app's copy, not a private one.

## Scope

Read this before adopting — the boundaries are deliberate, not provisional.

|               |                                                                                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Signals**   | Logs and traces. **Metrics are not implemented** — a metrics target is a type error, not a silent no-op.                                                                                 |
| **Runtime**   | **Node 22.15+**, and **Cloudflare Workers (workerd) with Node.js compatibility**. Trace nesting needs `AsyncLocalStorage`; browsers and other edge runtimes lack it and are unsupported. |
| **Transport** | OTLP over HTTP. Any OTLP-compatible backend works; presets exist for convenience, not lock-in.                                                                                           |
| **Instances** | One pipeline per process (per isolate on Workers). Providers are registered globally, as OTel intends.                                                                                   |
| **OTel SDK**  | JS SDK 3.x (`@opentelemetry/sdk-trace`, `sdk-logs` 3.x) and API 1.10+. See [Upgrading from 1.x](#upgrading-from-1x).                                                                     |

## Quickstart

```ts
import { createObservability } from '@er1c/observability';
import { nodePreset } from '@er1c/observability/presets/node';

export const observability = createObservability({
  serviceName: 'my-api',
  ...nodePreset(),
  exporters: [
    { signal: 'logs', url: 'https://otlp.example.com/v1/logs' },
    { signal: 'traces', url: 'https://otlp.example.com/v1/traces' },
  ],
});

const log = observability.createLogger('checkout');
log.info('order placed', { order_id: 'o_123' }); // `log.log` is the same call

await observability.withSpan('charge-card', async (record) => {
  const result = await stripe.charge();
  record({ amount_cents: result.amount }); // attributes known only mid-flight
  return result;
});
```

Call `createObservability` **once**, at your process entry point — `instrumentation.ts`
in Next.js, or wherever your server starts.

## Flushing — the part everyone gets wrong

Batched telemetry lives in memory until the batch fills or a timer fires. A
serverless runtime freezes the process the moment it responds, so that timer
usually never runs and the queue dies silently.

This package makes flushing nobody's job: every processor flushes itself when a
record is emitted, through whatever mechanism you supply as
`scheduleBackgroundWork`. Pick the adapter for your platform.

```ts
import { vercelScheduler } from '@er1c/observability/adapters/vercel'; // waitUntil
import { nextScheduler } from '@er1c/observability/adapters/next'; // after()
import { cloudflareScheduler } from '@er1c/observability/adapters/cloudflare'; // waitUntil
import { noopScheduler } from '@er1c/observability/adapters/noop'; // long-lived process
```

Getting this wrong does not throw. It loses data quietly, which is why the
package owns it rather than leaving it to each call site.

### When the caller must wait: `flush()`

Background work is enough when nothing depends on the telemetry being out by
a certain point. Sometimes something does. `flush()` drains every processor
now and resolves when it is sent or `flushTimeoutMs` has passed (default 3 s),
whichever is first. It never rejects.

```ts
await observability.flush();
```

Use it at the end of a Cloudflare Workflow step (below), at the end of a
script, and in tests that assert on what was exported.

## Seams

The core takes no dependency on a platform or vendor. Everything below is a
function you supply:

| Seam                     | What it decides                                                    |
| ------------------------ | ------------------------------------------------------------------ |
| `exporters`              | Where telemetry goes (`ExporterTarget[]`)                          |
| `scheduleBackgroundWork` | How work runs after a response is sent                             |
| `mirror`                 | How records reach your own console / log drain                     |
| `onDiagnostic`           | Where the pipeline reports its **own** health                      |
| `onError`                | Optional vendor hook for richer error capture                      |
| `onFlush`                | Anything else to drain alongside — a vendor SDK with its own queue |
| `urlGuard`               | Refuse destinations, e.g. for data residency                       |
| `traceFilter`            | Which spans are worth paying for                                   |
| `spanProcessors`         | Your own processors, fed every exported span (PostHog LLM, …)      |
| `redact`                 | What must never leave, rewritten on every span and log record      |

`onDiagnostic` is worth wiring on day one. Telemetry that cannot report its own
health is undebuggable, and silence that means "healthy" is indistinguishable from
silence that means "never initialised".

## Controlling trace volume

Registering a global tracer provider also switches on the spans your dependencies
emit, and some of them cannot be turned off at source. `traceFilter` gives you two
mechanisms:

```ts
traceFilter: {
  // Drop the whole trace for an uninformative request path. Children inherit the
  // decision, so framework and auth spans nested inside go with it.
  ignorePath: (path) => path === '/health',

  // Drop one finished span, leaving the rest of its trace intact. For framework
  // plumbing that sits in the middle of work you care about.
  ignoreSpan: (span) => span.name === 'resolve segment modules',
}
```

One rule: **drop leaves, or drop whole subtrees.** A dropped span whose children
survive orphans them — they point at a parent that was never exported, and a
backend rendering traces as a tree may hide them entirely.

## Redaction

`redact` rewrites every finished span and every log record before any
exporter — or any processor you add — receives it. There is no path out that
skips it.

```ts
redact: {
  // Every attribute: on spans, span events, span links and log records.
  // Return `undefined` to drop it.
  attribute: (key, value, site) => {
    if (key.startsWith('gen_ai.input.') || key.startsWith('gen_ai.output.')) return undefined;
    return typeof value === 'string' ? scrub(value) : value;
  },
  // Text that is not an attribute: span and event names, status messages,
  // string log bodies.
  text: scrub,
}
```

Two hooks rather than one "rewrite this span" callback, because the hard part
of redaction is coverage. A span carries text in six places, and the one most
often missed is the error: `recordException` puts the message and stack trace
on the `exception` **event's** attributes, and the status message repeats the
message. Both hooks reach all of them.

- **It fails closed.** A hook that throws drops the attribute (or replaces the
  text with `[redaction failed]`) and reports once through `onDiagnostic`. A
  filter that fails open costs money; a redactor that fails open costs the
  thing it was meant to protect.
- **Spans are rewritten as views.** The SDK's span object is left as recorded;
  exporters and processors receive a copy-on-read view with the redacted
  fields. A processor that keys state on the span object between `onStart`
  and `onEnd` therefore sees a different object at `onEnd`.
- **`onStart` sees the live span**, unredacted — it is still being written.
  Exporters read spans at `onEnd` only.
- A non-string log body (from another emitter; this package's logger only
  writes strings) is passed through.

## Your own span processors

`spanProcessors` adds processors inside the pipeline, next to the package's
OTLP exporters. PostHog's LLM analytics is the usual reason:

```ts
import { PostHogSpanProcessor } from '@posthog/ai/otel';

createObservability({
  serviceName: 'jobs',
  exporters: posthogExporters({ host, apiKey, signals: ['logs', 'traces'] }),
  spanProcessors: [new PostHogSpanProcessor({ projectToken: apiKey, host, privacyMode: true })],
  redact,
});
```

Every finished span takes one path:

```
traceFilter.ignoreSpan → redact → [ OTLP exporters…, spanProcessors… ]
```

- A span the filter drops goes **nowhere**, your processors included.
- Your processors receive the **redacted** span.
- They come after the package's exporters, and one throwing does not cost the
  others their span.
- They are **flushed with the pipeline**: by self-flushing and by `flush()`.
  PostHog's processor batches on its own; you do not need to flush it
  separately.
- Processors alone are enough to build a tracer provider; no `traces` exporter
  target is required.

## Cloudflare Workers

Supported on workerd with Node.js compatibility, which provides the
`AsyncLocalStorage` (`node:async_hooks`) that span nesting needs. It is on by
default for compatibility dates from 2026-08-04; Workers on an earlier date add
`nodejs_compat` to `compatibility_flags`.

**One pipeline per isolate, one scheduler for every request.** A Worker's
`ExecutionContext` arrives per invocation, while the providers are built once
and shared by every request the isolate serves. `cloudflareScheduler` therefore
does not capture a `ctx`: it uses the runtime's `waitUntil` import from
`cloudflare:workers`, which resolves the invocation that is current when it is
called.

```ts
import { createObservability, type Observability } from '@er1c/observability';
import { flushAfter } from '@er1c/observability/adapters/cloudflare';
import { cloudflarePreset } from '@er1c/observability/presets/cloudflare';

let observability: Observability | undefined;

// `env` exists only inside an invocation, so the pipeline is built on first use.
const getObservability = (env: Env): Observability =>
  (observability ??= createObservability({
    serviceName: 'jobs',
    ...cloudflarePreset({ versionMetadata: env.CF_VERSION_METADATA, environment: env.ENVIRONMENT }),
    exporters: posthogExporters({
      host: env.POSTHOG_HOST,
      apiKey: env.POSTHOG_KEY,
      signals: ['logs', 'traces'],
    }),
  }));

export default {
  fetch: (request, env, ctx) =>
    flushAfter(getObservability(env), ctx, () => app.fetch(request, env)),

  queue: (batch, env, ctx) => flushAfter(getObservability(env), ctx, () => consume(batch, env)),
} satisfies ExportedHandler<Env>;
```

`flushAfter` hands one full flush to `ctx.waitUntil` once the handler is done.
Self-flushing already schedules one when the first span ends; `flushAfter`
covers what that cannot see. An isolate serves requests concurrently and the
scheduled drain is shared, so a request that ends while another request's
drain is in flight can have its last spans miss it.

The preset leaves console mirroring **off**. Workers Logs captures `console` on
its own, and if Cloudflare also exports those logs to the backend this package
exports to, every record arrives twice. Pass `mirrorToConsole: true` to see
records in `wrangler tail`.

### Workflows

A Workflow instance can hibernate or be restarted mid-run, losing its
in-memory state. When it resumes, completed steps return their stored results
without running their bodies again, and code outside steps may run again. So
two rules:

1. **Flush inside the step, after its spans have ended.** A span still queued
   when `step.do` returns is lost: the replay skips the code that could have
   sent it. Background work is not enough here; await it.
2. **Derive the trace from the instance id.** Ambient context does not survive
   the re-entry, so every step joins one trace through `traceFrom`.

```ts
export class Reading extends WorkflowEntrypoint<Env, Params> {
  async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    const obs = getObservability(this.env);

    const report = await step.do('read', async () => {
      const result = await obs.withSpan('reading.read', () => read(event.payload), {
        traceFrom: event.instanceId, // a UUID: becomes the trace id
      });
      await obs.flush(); // after withSpan, not inside it
      return result;
    });
    // …
  }
}
```

Flushing _inside_ `withSpan` sends everything except that span, which has not
ended yet. When the run finishes, `recordSpan(name, { traceFrom, asRoot: true,
… })` emits the trace's real root, which backends that list root spans need to
find the trace at all.

## Presets

Presets hold the environment knowledge the core refuses to have. They are plain
functions returning config — use one, compose several, or write your own.

```ts
import { nodePreset } from '@er1c/observability/presets/node'; // console mirroring
import { vercelPreset } from '@er1c/observability/presets/vercel'; // env, build id, scheduler
import { cloudflarePreset } from '@er1c/observability/presets/cloudflare'; // scheduler, version, no mirror
import { posthogExporters, hostSuffixGuard } from '@er1c/observability/presets/posthog';
```

## Tracing work that spans processes

A workflow re-entered from the top at every step boundary cannot propagate
ambient context. If the work already has a UUID, derive the trace identity from
it and every invocation joins one trace with nothing to pass around:

```ts
await observability.withSpan('step', run, { traceFrom: jobId });
```

`traceIdFromUuid` (from `@er1c/observability/trace-ids`) gives the same trace
id outside a span — to link a job row to its trace, for example. See
[Workflows](#workflows) for the Cloudflare pattern.

## Upgrading from 1.x

2.0 moves to the OpenTelemetry JS SDK 3.x. The package's own API is unchanged;
what changes is around it.

- **`@opentelemetry/api` is a peer dependency, `^1.10.0`.** Install it in the
  app. SDK 3.x requires API 1.10; SDK 2.x refuses it, so 1.x of this package
  could not be installed next to an app on API 1.10.
- **Node 22.15+**, the SDK 3.x floor (Node 20 is end-of-life).
- **Types** come from `@opentelemetry/sdk-trace` instead of
  `@opentelemetry/sdk-trace-base`. If you import `ReadableSpan` for a
  `traceFilter.ignoreSpan` predicate, change the import.
- **Bundlers** must support `package.json` `imports` (webpack 5.54+, any
  current Vite, esbuild or Wrangler): the SDK selects its Node or non-Node
  build through `#platform`. See the SDK's
  [3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md).
- A 1.x and a 2.x copy of this package in one process keep separate
  registries, as two majors always have.

## License

MIT
