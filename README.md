# @er1c/observability

An OpenTelemetry pipeline for **logs and traces** that survives serverless.

Wiring OTel by hand is not hard. Getting batched telemetry out of a function that
freezes the moment it responds is, and that is what this package exists for. Every
vendor and platform concern is a parameter, so the core knows nothing about your
host, your exporter, or your cloud.

**Start here: [Getting started](docs/getting-started.md)** (install, one
configuration file, environment variables, wiring, verification), then the
[documentation](docs/README.md) in order.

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
// src/observability.ts — the one configuration module
import { createObservability, optionsFromEnv } from '@er1c/observability';
import { nodePreset } from '@er1c/observability/presets/node';

export const observability = createObservability({
  ...nodePreset(),
  // OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_HEADERS, OTEL_SERVICE_NAME, …
  ...optionsFromEnv(process.env, { serviceName: 'my-api' }),
});
```

```ts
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

## Documentation

Read in this order ([index](docs/README.md)):

1. [Getting started](docs/getting-started.md): install, one configuration
   file, environment variables and secrets, wiring, verification
2. [Server side](docs/server.md): Next.js, plain Node, Vercel, Cloudflare
   Workers (fetch, queue, cron, Workflows); logs, spans, errors, redaction,
   PostHog LLM analytics
3. [Client side](docs/client.md): the browser's session and trace on server
   spans, and consent
4. [Across async boundaries](docs/async.md): queues, Workflows, cron
5. [Troubleshooting](docs/troubleshooting.md)

For coding agents: [docs/agents.md](docs/agents.md). Complete, type-checked
examples: [`examples/`](examples).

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

Where the caller must not move on before telemetry is out — the end of a
Cloudflare Workflow step, a script, a test — `await observability.flush()`. It
resolves when everything is sent or after `flushTimeoutMs`, and never rejects.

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
| `sampler`                | Which new traces are recorded (a ratio, for example)               |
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

## Presets

Presets hold the environment knowledge the core refuses to have. They are plain
functions returning config — use one, compose several, or write your own.

```ts
import { nodePreset } from '@er1c/observability/presets/node'; // console mirroring
import { vercelPreset } from '@er1c/observability/presets/vercel'; // env, build id, scheduler
import { cloudflarePreset } from '@er1c/observability/presets/cloudflare'; // scheduler, version, no mirror
import { posthogExporters, hostSuffixGuard } from '@er1c/observability/presets/posthog';
```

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
