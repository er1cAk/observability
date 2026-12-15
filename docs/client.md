# Client side

**The package does not run in the browser.** Span nesting needs
`AsyncLocalStorage`, which browsers do not have. There is no browser build,
and importing the package into client code is unsupported. Use your
product-analytics SDK in the browser (posthog-js, for example). This page shows
how the browser and the server end up describing the same work.

The browser can pass two different things, and they answer different
questions:

|                        | What it links                                                 | How it travels                                  |
| ---------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| **Session and person** | Server spans ↔ the user's session (replay, events, person)   | posthog-js `tracing_headers`                    |
| **Trace context**      | The server's spans become children of a browser-started trace | A W3C `traceparent` header, from your own fetch |

Most apps on PostHog want the first. Add the second only when you need the
browser's action and the server's work in one trace tree; read
[the caveat](#the-missing-browser-span) first.

## Session and person ids: posthog-js `tracing_headers`

```ts
export const initAnalytics = (config: BrowserAnalyticsConfig): void => {
  posthog.init(config.projectToken, {
    api_host: config.apiHost,
    tracing_headers: config.apiHostnames, // your API's hostnames: no scheme, no path
    opt_out_capturing_by_default: true,
  });
};
```

The values come from the app's public build-time configuration
(`NEXT_PUBLIC_POSTHOG_TOKEN`, `import.meta.env.VITE_POSTHOG_TOKEN`, or
whatever your framework uses), not from literals. The project token reaches
every browser anyway, but it differs per environment and gets rotated, which
makes it configuration
([getting-started.md](getting-started.md#where-the-values-live)).

posthog-js then adds `X-POSTHOG-SESSION-ID`, `X-POSTHOG-DISTINCT-ID` and
`X-POSTHOG-WINDOW-ID` to every `fetch` and `XMLHttpRequest` sent to those
hostnames
([PostHog: link session replay](https://posthog.com/docs/llm-analytics/link-session-replay)).
`tracing_headers` is the current name. posthog-js's own type definitions mark
`__add_tracing_headers` and `addTracingHeaders` as deprecated aliases, so use
those only on old versions. These headers are **not** a `traceparent` and do
not start a trace. Full file:
[`examples/browser/posthog.ts`](../examples/browser/posthog.ts).

On the server, put the ids on the span that handles the request, under the
attribute names PostHog's own tracing uses (`sessionId`, `posthogDistinctId`;
[PostHog: Node.js tracing](https://posthog.com/docs/distributed-tracing/installation/nodejs)):

```ts
export const browserIdsFrom = (headers: Headers): Record<string, string> => {
  const ids: Record<string, string> = {};
  const sessionId = headers.get('x-posthog-session-id');
  const distinctId = headers.get('x-posthog-distinct-id');
  if (sessionId) ids.sessionId = sessionId;
  if (distinctId) ids.posthogDistinctId = distinctId;
  return ids;
};

observability.withSpan('readings.get', async (record) => {
  record(browserIdsFrom(request.headers));
  // …
});
```

`Headers` is what Next.js route handlers, Vercel Functions and Workers hand
you. On a plain Node server, read `request.headers['x-posthog-session-id']`.
These are attributes of the one span you put them on, not of its children. If
you need them on LLM spans for PostHog's LLM analytics, pass them to the AI
call as its telemetry metadata.

## Trace context: a `traceparent` from the browser

The browser starts a trace by sending a W3C `traceparent` header; the server
continues it. posthog-js does not do this, so a small fetch wrapper does. Full
file: [`examples/browser/traced-fetch.ts`](../examples/browser/traced-fetch.ts).

```ts
export const createTracedFetch = (tracedOrigins: readonly string[]) => {
  const traced = new Set(tracedOrigins); // your API's origins, from config; never a third party
  return (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input, location.href);
    if (!traced.has(url.origin)) return fetch(url, init);
    const headers = new Headers(init.headers);
    headers.set('traceparent', `00-${hex(16)}-${hex(8)}-01`); // version-traceid-parentid-flags
    return fetch(url, { ...init, headers });
  };
};
```

### The server continuing it

| Server             | How                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js            | Register the W3C propagator globally in `instrumentation.ts`. Next.js then continues the header on its own request span ([server.md](server.md#node-nextjs)). |
| Plain Node, Vercel | `continueTrace(request.headers…traceparent, () => observability.withSpan(…))`                                                                                 |
| Workers            | `continueTrace(request.headers.get('traceparent'), () => …)` inside `flushAfter`                                                                              |

`continueTrace` is in
[`examples/shared/trace-context.ts`](../examples/shared/trace-context.ts). A
missing or malformed header starts a new trace rather than failing.

### The missing browser span

The browser never exports its span. Nothing in the browser runs an OTel
pipeline, so the server's first span has a parent that no backend ever
receives. Backends deal with that differently:

- Tree views (Jaeger, Tempo, Honeycomb) show the server spans under a missing
  parent. That is usually fine.
- **PostHog's span list shows root spans by default**, and a span with a
  parent is not a root. So the request's trace can drop out of that list. It
  is still reachable by trace id, and through the session and person ids
  above.

If that matters, either do not send `traceparent` and link through
`sessionId` instead, or send one only for flows you look up by trace id.

### CORS

When the API is on another origin, both kinds of header are non-simple
request headers. The browser sends a preflight, and the server must allow
them:

```
Access-Control-Allow-Headers: traceparent, x-posthog-session-id, x-posthog-distinct-id, x-posthog-window-id
```

Without that the preflight fails, and so does the request itself.

## Consent

- **Session and person ids are personal data.** Put posthog-js behind
  consent (`opt_out_capturing_by_default: true`, then `opt_in_capturing()`
  when the visitor agrees), and on the server record the ids only for
  requests that carry them. Once these ids are span attributes, your trace backend holds
  personal data too. Cover it in your retention policy, and remove the ids
  with `redact` if you cannot.
- **A `traceparent` is random ids and carries nothing about the person.** A
  trace that crosses into an analytics tool, though, can be joined to one. If
  you cannot rule that out, send it only after consent too.
- Send either header only to your own origins. Both examples restrict the
  hostnames.

Whether posthog-js stops sending the tracing headers while capture is opted
out is not stated in PostHog's docs; check the behaviour of your posthog-js
version in the browser's network tab.

---

Next: [Across async boundaries](async.md): queues, Workflows and cron.
