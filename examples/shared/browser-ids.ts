/**
 * The PostHog browser ids that posthog-js's `tracing_headers` option sends
 * (X-POSTHOG-SESSION-ID, X-POSTHOG-DISTINCT-ID), as span attributes under the
 * names PostHog's own tracing uses (`sessionId`, `posthogDistinctId`).
 *
 * Read from a Fetch API `Headers`, which Next.js route handlers, Vercel
 * Functions and Workers all hand you. Header names are case-insensitive.
 */
export const browserIdsFrom = (headers: Headers): Record<string, string> => {
  const ids: Record<string, string> = {};
  const sessionId = headers.get('x-posthog-session-id');
  const distinctId = headers.get('x-posthog-distinct-id');
  if (sessionId) ids.sessionId = sessionId;
  if (distinctId) ids.posthogDistinctId = distinctId;
  return ids;
};
