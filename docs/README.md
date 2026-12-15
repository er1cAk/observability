# Documentation — start here

Read in this order. Each page ends with a link to the next.

1. **[Getting started](getting-started.md)**: install, the one configuration
   file, environment variables and secrets, wiring per runtime, and checking
   that data arrives. Do this first, even if you only need one runtime.
2. **[Server side](server.md)**: logs, spans, errors and flushing, with a
   complete example for Next.js, plain Node, Vercel and Cloudflare Workers
   (fetch, queue, cron, Workflows). Also redaction, and your own span
   processors such as PostHog LLM analytics.
3. **[Client side](client.md)**: the package does not run in the browser.
   Covers how the browser's session and trace reach server spans, CORS, and
   consent.
4. **[Across async boundaries](async.md)**: queues, Workflows and step
   functions, cron; a carried `traceparent` versus a derived trace, with a
   diagram of the whole path.
5. **[Troubleshooting](troubleshooting.md)**: symptom first. Covers spans not
   nesting, nothing exported, PostHog's 200, duplicated logs, redaction, and
   API versions.

Alongside:

- **[For coding agents](agents.md)**: the Claude Code skill and review agent
  that ship with the package, and how to install them.
- **[`examples/`](../examples)**: the complete files the docs quote from,
  type-checked against the package. Start with
  [`shared/observability.config.ts`](../examples/shared/observability.config.ts).

---

Next: [Getting started](getting-started.md).
