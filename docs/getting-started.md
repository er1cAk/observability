# Getting started

From nothing to traces and logs arriving in your backend, in five steps:
install, one configuration file, environment variables, wiring per runtime,
and verification. Every value that differs between machines comes from the
environment. Nothing (no key, no host, no endpoint) is written in code.

## 1. Install

```bash
npm i @er1c/observability @opentelemetry/api
```

`@opentelemetry/api` (`^1.10.0`) is a peer dependency: the pipeline registers
itself on the API's process-wide globals, so it has to be your app's copy.
Add `@opentelemetry/core` too if you will carry a trace across a queue or from
the browser ([async.md](async.md)). Add `@posthog/ai` if you want PostHog's LLM
analytics.

Runtimes: Node 22.15+, and Cloudflare Workers with Node.js compatibility (on
by default for compatibility dates from 2026-08-04; earlier dates add
`nodejs_compat`). Not the browser ([client.md](client.md)).

## 2. One configuration file

Create **one** module that builds the pipeline, and import it everywhere else.
It reads all of its configuration from the environment it is given:
`process.env` on Node, the `env` bindings object on Workers.

```ts
// src/observability.ts
import { createObservability, optionsFromEnv, parseLogLevel } from '@er1c/observability';
import { nodePreset } from '@er1c/observability/presets/node';

import { redact } from './redaction';

export const observability = createObservability({
  ...nodePreset(), // console mirror and diagnostics; the runtime part (step 4)
  ...optionsFromEnv(process.env, { serviceName: 'web' }), // endpoint, headers, name, version, sampler
  logLevel: parseLogLevel(process.env.LOG_LEVEL),
  redact,
});
```

The complete version, with the PostHog LLM processor and a data-residency
guard, is
[`examples/shared/observability.config.ts`](../examples/shared/observability.config.ts).
It exports a function, `observabilityOptions(env, serviceName)`, so Node and
Workers entry points share it.

**Order matters:** presets first, `optionsFromEnv` after them. A preset
guesses the environment and version from its platform; an explicit
`OTEL_RESOURCE_ATTRIBUTES` should win over that guess. `optionsFromEnv` only
returns the keys that are set, so a preset's value survives when the variable
is absent.

`redact` is the one thing that is code, not configuration: what counts as
sensitive is a property of your app. Start from
[`examples/shared/redaction.ts`](../examples/shared/redaction.ts) and see
[server.md](server.md#redaction).

## 3. Environment variables

`optionsFromEnv(env, { serviceName })` reads the standard OpenTelemetry
variables. Anything set but unusable (a missing endpoint, a malformed header
list, an unsupported sampler) comes back as `configErrors`, and
`createObservability` reports each one through `onDiagnostic` at startup as an
error. To turn export off on purpose, set a variable for it; an empty
configuration is not "off", it is reported as an error.

### Environment variables

| Variable                                                                 | Required                                                         | Example                                                         | Notes                                                                                                                                                                |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                            | yes, unless one of the next two is set for every exported signal | `https://eu.i.posthog.com/i`                                    | Base URL; `/v1/traces` and `/v1/logs` are appended.                                                                                                                  |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | optional                                                         | `https://collector.internal/v1/traces`                          | Used as given, and win over the base URL.                                                                                                                            |
| `OTEL_EXPORTER_OTLP_HEADERS`                                             | per backend; PostHog: yes                                        | `Authorization=Bearer%20phc_…`                                  | **Secret.** `key=value` pairs separated by commas, values URL-encoded.                                                                                               |
| `OTEL_EXPORTER_OTLP_TRACES_HEADERS`, `…_LOGS_HEADERS`                    | optional                                                         | `x-team=core`                                                   | Merged over the shared headers, key by key.                                                                                                                          |
| `OTEL_SERVICE_NAME`                                                      | optional                                                         | `web`                                                           | Falls back to `service.name` in the resource attributes, then to the `serviceName` you pass.                                                                         |
| `OTEL_RESOURCE_ATTRIBUTES`                                               | recommended                                                      | `deployment.environment.name=production,service.version=v2.0.0` | Only `service.name`, `service.version` and `deployment.environment.name` are applied; others are reported.                                                           |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG`                         | optional                                                         | `parentbased_traceidratio`, `0.25`                              | `always_on`, `always_off`, `traceidratio` and their `parentbased_` forms. All are applied parent-based: they decide new traces, and child spans follow their parent. |
| `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`                             | optional                                                         | `none`                                                          | `otlp` (default) or `none`. `none` turns one signal off on purpose.                                                                                                  |
| `OTEL_SDK_DISABLED`                                                      | optional                                                         | `true`                                                          | Turns export off entirely, with no errors about missing endpoints.                                                                                                   |
| `OTEL_EXPORTER_OTLP_PROTOCOL`                                            | optional                                                         | `http/json`                                                     | The package sends `http/json` only; any other value is reported.                                                                                                     |
| `LOG_LEVEL`                                                              | optional                                                         | `debug`                                                         | App variable, read in your config module: lowest exported log level (`debug`, `info`, `warn`, `error`).                                                              |
| `OTEL_ALLOWED_HOST_SUFFIX`                                               | optional                                                         | `eu.i.posthog.com`                                              | App variable used by the example config: refuse endpoints outside it (data residency).                                                                               |
| `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST`                                  | for PostHog LLM analytics                                        | `phc_…`, `https://eu.i.posthog.com`                             | App variables used by the example config for `PostHogSpanProcessor`.                                                                                                 |

All of these apply to every runtime. Only where they are set differs (below).
Templates: [`examples/.env.example`](../examples/.env.example) for Node,
Next.js and Vercel, and
[`examples/cloudflare/.dev.vars.example`](../examples/cloudflare/.dev.vars.example)
for Workers.

For PostHog, take the host from your project's region (`eu.i.posthog.com` or
`us.i.posthog.com`), plus `/i`. The header value is
`Authorization=Bearer%20<project token>`; `%20` is the encoded space.

### Where the values live

| Runtime            | Local development                   | Deployed                                                                                                                                 |
| ------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Node, Next.js      | `.env.local` (gitignored)           | Your host's environment or secrets manager (Vault, AWS Secrets Manager, Infisical, Doppler…)                                             |
| Vercel             | `vercel env pull` into `.env.local` | Project → Settings → Environment Variables, per environment (Production, Preview, Development)                                           |
| Cloudflare Workers | `.dev.vars` (gitignored)            | Secrets: `wrangler secret put OTEL_EXPORTER_OTLP_HEADERS`. Non-secret values: `vars` in `wrangler.jsonc`. Both arrive as `env` bindings. |

Commit the `.example` files, never the filled-in ones.

**The PostHog project key is send-only, and still belongs in configuration.**
A `phc_` project token can only _ingest_ events; it cannot read data, and
posthog-js ships it to every browser. Leaking it is not a breach. It still
belongs in the environment, not in code:

- each environment needs its own project, or development traffic pollutes
  production;
- someone who has it can send junk into your project, so you will rotate it
  one day, and rotation should be a configuration change, not a release;
- a literal key in code trips secret scanners, and teaches the next person to
  put a real secret in the same place.

Personal API keys (`phx_…`) are real secrets with read access. They have no
place in telemetry configuration at all.

### Per environment

| Environment                       | Suggested settings                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Local development, no backend     | `OTEL_SDK_DISABLED=true`. Records still reach the console through the preset's mirror.                                        |
| Local development, with a backend | A development project's endpoint and key, `LOG_LEVEL=debug`, `deployment.environment.name=development`                        |
| Preview / staging                 | Its own project (or the same project with `deployment.environment.name=preview`), `LOG_LEVEL=debug`                           |
| Production                        | Export on, `LOG_LEVEL=info`, `deployment.environment.name=production`, a sampler if the volume calls for one                  |
| Tests                             | No variables. Pass `exporters: []` and an in-memory `spanProcessors` entry ([server.md](server.md#your-own-span-processors)). |

## 4. Wire it per runtime

The configuration module stays the same. Only the runtime part changes:

| Runtime            | Add to the config                                                   | And                                                                                           |
| ------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Next.js            | `scheduleBackgroundWork: nextScheduler`                             | Import the module from `instrumentation.ts` `register()` ([server.md](server.md#node-nextjs)) |
| Vercel             | `...vercelPreset()`                                                 | Nothing else ([server.md](server.md#vercel))                                                  |
| Plain Node         | —                                                                   | `await observability.shutdown()` on `SIGTERM` ([server.md](server.md#node-plain-http-server)) |
| Cloudflare Workers | `...cloudflarePreset({ versionMetadata })`; build lazily from `env` | Wrap every handler in `flushAfter` ([server.md](server.md#cloudflare-workers))                |

On Workers, the module exports a getter rather than a value, because `env`
exists only inside an invocation:

```ts
let observability: Observability | undefined;

export const getObservability = (env: Env): Observability =>
  (observability ??= createObservability({
    ...cloudflarePreset({ versionMetadata: env.CF_VERSION_METADATA }),
    ...observabilityOptions(env, 'jobs'),
  }));
```

## 5. Verify that data arrives

1. **Start the app and read the console.** `[otel] ready: service=web
version=… env=… level=… targets=[traces→…, logs→…]` means the pipeline was
   built with the targets you expect. An `[otel] config: …` line is a problem
   with a variable. Fix it before going further.
2. **Make one request** that goes through a `withSpan` and writes a log line.
3. **Watch for `export failed`** lines. They carry the destination's error.
   No line is not proof yet (see 4).
4. **Look in the backend.** In PostHog, open its traces and logs views and filter by
   your `service.name`. PostHog answers HTTP 200 even for a wrong token, so the
   UI is the only proof that anything was stored.

Nothing after a minute? Go to [troubleshooting.md](troubleshooting.md#nothing-is-exported).

---

Next: [Server side](server.md), with complete examples for each runtime.
