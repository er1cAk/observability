# Across async boundaries

Ambient context — the "current span" that makes nesting work — lives in
`AsyncLocalStorage` and ends where the process or invocation ends. Anything
that crosses a queue, a Workflow step or a timer has to carry the trace
explicitly. There are two ways, and they suit different work:

|                 | Carried `traceparent`                                                                    | Derived trace (`traceFrom`)                                                                    |
| --------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| What travels    | A W3C `traceparent` string in the message or params                                      | Nothing: the trace id is computed from a UUID the work already has                             |
| Resulting trace | The consumer's spans are children of the producer's span: one tree from the request down | One trace per job, the same however many times the job is re-entered                           |
| Needs           | A field in the payload                                                                   | A UUID (any 128-bit hex)                                                                       |
| Use for         | Queue consumers, fan-out, anything run once per message                                  | Workflows and step functions that re-run from the top; a job row you want to link to its trace |

## The whole path

```mermaid
flowchart LR
  B["Browser<br/>tracedFetch / posthog-js tracing_headers"]
  S["Server request span<br/>continueTrace(traceparent)"]
  Q[("Queue<br/>message.traceparent")]
  C["Consumer span<br/>continueTrace(message.traceparent)"]
  W["Workflow steps<br/>withSpan(…, { traceFrom: instanceId })<br/>await flush() per step"]
  L["LLM call span<br/>(AI SDK, gen_ai.*)"]
  X["OTLP backend<br/>(PostHog /i/v1/traces, /i/v1/logs)"]
  P["PostHog LLM analytics<br/>/i/v0/ai/otel"]

  B -- "traceparent, X-POSTHOG-SESSION-ID" --> S
  S -- "traceparentOf()" --> Q --> C
  C -- "create({ id: uuid, params: { traceparent } })" --> W
  W --> L
  S & C & W & L -- "redact → OTLP exporters" --> X
  L -- "redact → spanProcessors" --> P
```

Everything leaves through the same pipeline: filter, then `redact`, then the
OTLP exporters and your `spanProcessors`. Full code for every hop is in
[`examples/cloudflare/worker.ts`](../examples/cloudflare/worker.ts).

## Queues

The producer takes the `traceparent` **inside** the span that sends, and the
consumer continues it:

```ts
// producer
await observability.withSpan('queue.send', () =>
  env.READINGS.send({ readingId, traceparent: traceparentOf() })
);

// consumer
for (const message of batch.messages) {
  await continueTrace(message.body.traceparent, () =>
    observability.withSpan('readings.consume', async () => {
      /* … */ message.ack();
    })
  );
}
```

- Take it inside the send span, not before it: the consumer then hangs under
  the send, and the gap between the two is queue latency you can see.
- Continue each message separately. A batch can mix messages from many
  traces.
- A message without a `traceparent` (an old message, a retry from a tool) is
  handled normally, as a trace of its own.
- Retries re-deliver the same `traceparent`, so every attempt lands in the
  original trace as a sibling. That is usually what you want when debugging a
  retry.

`traceparentOf` and `continueTrace` are in
[`examples/shared/trace-context.ts`](../examples/shared/trace-context.ts)
(needs `@opentelemetry/core`). The same pair works for any transport: SQS
message attributes, a Redis job's data, an HTTP call to another service.

## Workflows and step functions

A Cloudflare Workflow, an Inngest function or a Temporal workflow re-enters
its code after a restart, a sleep or a failure. Completed steps return their
stored result without running their bodies. Two consequences:

1. **Flush inside each step, after its spans have ended, and await it.** A span
   still queued when the step returns may never be sent: the replay skips the
   code that could have sent it.
2. **Ambient context does not survive the re-entry.** Each step has to find
   its trace on its own.

`traceFrom` handles (2) without carrying anything. The workflow's UUID _is_ a
trace id, so every step derives the same one:

```ts
const draft = await step.do('draft', async () => {
  const result = await obs.withSpan('reading.draft', () => callModel(id), {
    traceFrom: event.instanceId,
  });
  await obs.flush();
  return result;
});
```

Each step's span gets a parent derived from the same id: a _remote_ parent
that no step creates. Emit it once, at the end, so the trace has a real root
(PostHog's span list shows only roots by default):

```ts
await step.do('close trace', async () => {
  obs.recordSpan('reading.run', {
    startedAt,
    endedAt: Date.now(),
    traceFrom: event.instanceId,
    asRoot: true,
  });
  await obs.flush();
});
```

Take `startedAt` from a step (`await step.do('start', async () => Date.now())`):
a value computed in `run()` itself is recomputed on every re-entry.

**Which to use?**

- `traceFrom` when the job is its own unit, looked up by its id. One trace per
  job, with a root, however long it runs. This is the default for Workflows.
- A carried `traceparent` (in the Workflow's params, which persist across
  re-entries) when the run should appear _inside_ the request that started
  it. Wrap each step's work in `continueTrace(event.payload.traceparent, …)`.
  The trace then has no root of its own; its root is the request.
- Do not combine them on one span: `traceFrom` replaces the active context.
  To keep a pointer from the job's trace back to the request, store the
  request's `traceparent` as an attribute, as the example does with
  `app.caller.traceparent`.

## Cron and scheduled work

A scheduled run has no caller, so it starts a trace of its own. Wrap the
handler in one span and flush at the end (`flushAfter` on Workers; awaited
`flush()` in a serverless cron function). Work it fans out carries the trace on
like any producer:

```ts
scheduled: (controller, env, ctx) =>
  flushAfter(getObservability(env), ctx, () =>
    getObservability(env).withSpan('cron.sweep', async () => {
      await env.READINGS.send({ readingId: crypto.randomUUID(), traceparent: traceparentOf() });
    }, { attributes: { 'app.cron': controller.cron } })
  ),
```

To see all runs of one schedule side by side, filter on an attribute (`app.cron`
above). Deriving one trace for every run of a schedule (`traceFrom` with a
fixed UUID) would merge unrelated runs into a single, ever-growing trace.

---

Next: [Troubleshooting](troubleshooting.md).
