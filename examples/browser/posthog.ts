/**
 * posthog-js: the browser's session and person ids on requests to your API.
 * `tracing_headers` lists hostnames (no scheme, no path); posthog-js then adds
 * X-POSTHOG-SESSION-ID, X-POSTHOG-DISTINCT-ID and X-POSTHOG-WINDOW-ID to every
 * fetch and XMLHttpRequest to them. It sends no `traceparent`; see
 * traced-fetch.ts for that.
 */
import posthog from 'posthog-js';

posthog.init('phc_project_token', {
  api_host: 'https://eu.i.posthog.com',
  tracing_headers: ['api.example.com'],
  // Nothing is captured or sent until the visitor agrees; see docs/client.md.
  opt_out_capturing_by_default: true,
});

export const onConsent = (granted: boolean): void => {
  if (granted) posthog.opt_in_capturing();
  else posthog.opt_out_capturing();
};
