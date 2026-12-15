/**
 * A `fetch` that starts a trace in the browser and hands it to the server as
 * a W3C `traceparent`. The package does not run here; this is all a browser
 * needs to *start* a trace the server continues.
 *
 * The browser's span is never exported, so the server's first span has a
 * parent that no backend receives. Read docs/client.md before using this with
 * a backend that lists root spans only.
 */
const hex = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');

/**
 * A fetch for the given origins — your own API, from the app's public
 * configuration; never a third party.
 */
export const createTracedFetch = (tracedOrigins: readonly string[]) => {
  const traced = new Set(tracedOrigins);
  return (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input, location.href);
    if (!traced.has(url.origin)) return fetch(url, init);

    const headers = new Headers(init.headers);
    // version-traceid-parentid-flags; 01 = sampled.
    headers.set('traceparent', `00-${hex(16)}-${hex(8)}-01`);
    return fetch(url, { ...init, headers });
  };
};
