/**
 * posthog-js: the browser's session and person ids on requests to your API.
 * `tracing_headers` lists hostnames (no scheme, no path); posthog-js then adds
 * X-POSTHOG-SESSION-ID, X-POSTHOG-DISTINCT-ID and X-POSTHOG-WINDOW-ID to every
 * fetch and XMLHttpRequest to them. It sends no `traceparent`; see
 * traced-fetch.ts for that.
 *
 * The values come from the app's public build-time configuration
 * (`NEXT_PUBLIC_*`, `import.meta.env.VITE_*`): the project token is sent from
 * every browser anyway, but it still differs per environment and is rotated
 * in one place, so it is configuration, not code.
 */
import posthog from 'posthog-js';

export interface BrowserAnalyticsConfig {
  /** The `phc_` project token. */
  projectToken: string;
  /** PostHog's ingest host for the project's region. */
  apiHost: string;
  /** Your API's hostnames, which receive the tracing headers. */
  apiHostnames: string[];
}

export const initAnalytics = (config: BrowserAnalyticsConfig): void => {
  posthog.init(config.projectToken, {
    api_host: config.apiHost,
    tracing_headers: config.apiHostnames,
    // Nothing is captured until the visitor agrees; see docs/client.md.
    opt_out_capturing_by_default: true,
  });
};

export const onConsent = (granted: boolean): void => {
  if (granted) posthog.opt_in_capturing();
  else posthog.opt_out_capturing();
};
