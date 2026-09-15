# @er1c/observability

An OpenTelemetry pipeline for **logs and traces** that survives serverless.

Wiring OTel by hand is not hard. Getting batched telemetry out of a function that
freezes the moment it responds is, and that is what this package exists for. Every
vendor and platform concern is a parameter, so the core knows nothing about your
host, your exporter, or your cloud.

```bash
npm i @er1c/observability
```

## Scope

Read this before adopting — the boundaries are deliberate, not provisional.

|               |                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Signals**   | Logs and traces. **Metrics are not implemented** — a metrics target is a type error, not a silent no-op.             |
| **Runtime**   | **Node 20+ only.** Trace context nesting needs `async_hooks`, so edge, workerd and browser runtimes are unsupported. |
| **Transport** | OTLP over HTTP. Any OTLP-compatible backend works; presets exist for convenience, not lock-in.                       |
| **Instances** | One pipeline per process. Providers are registered globally, as OTel intends.                                        |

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
import { noopScheduler } from '@er1c/observability/adapters/noop'; // long-lived process
```

Getting this wrong does not throw. It loses data quietly, which is why the
package owns it rather than leaving it to each call site.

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

## Presets

Presets hold the environment knowledge the core refuses to have. They are plain
functions returning config — use one, compose several, or write your own.

```ts
import { nodePreset } from '@er1c/observability/presets/node'; // console mirroring
import { vercelPreset } from '@er1c/observability/presets/vercel'; // env, build id, scheduler
import { posthogExporters, hostSuffixGuard } from '@er1c/observability/presets/posthog';
```

## Tracing work that spans processes

A workflow re-entered from the top at every step boundary cannot propagate
ambient context. If the work already has a UUID, derive the trace identity from
it and every invocation joins one trace with nothing to pass around:

```ts
import { traceIdFromUuid } from '@er1c/observability/trace-ids';

await observability.withSpan('step', run, { traceFrom: jobId });
```

## License

MIT
