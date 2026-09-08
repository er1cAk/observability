import type { ExporterTarget, UrlGuard } from '../types';

export interface PostHogPresetOptions {
  /** Region host, e.g. `https://eu.i.posthog.com`. */
  host: string;
  /** Project token — the public `phc_` key, not a personal `phx_` key. */
  apiKey: string;
  /** Defaults to logs only; traces and metrics are opt-in. */
  signals?: Array<'logs' | 'traces' | 'metrics'>;
}

/** PostHog's OTLP paths, current as of 2026-09. */
const PATHS: Record<'logs' | 'traces' | 'metrics', string> = {
  logs: '/i/v1/logs',
  traces: '/i/v1/traces',
  metrics: '/i/v1/metrics',
};

/**
 * Build plain OTLP targets for PostHog.
 *
 * Note when verifying delivery: PostHog's ingest endpoints return HTTP 200 for
 * a well-formed payload carrying an invalid token. A 2xx therefore proves the
 * request was accepted, not that anything was stored — confirm in the PostHog
 * UI rather than at the transport layer.
 */
export const posthogExporters = (options: PostHogPresetOptions): ExporterTarget[] => {
  const host = options.host.replace(/\/$/, '');
  const signals = options.signals ?? ['logs'];

  return signals.map((signal) => ({
    signal,
    url: `${host}${PATHS[signal]}`,
    headers: { Authorization: `Bearer ${options.apiKey}` },
  }));
};

/**
 * Refuse any destination outside a given host suffix.
 *
 * Data-residency rules are easy to break by copy-pasting an endpoint from
 * documentation — PostHog's docs show the US host throughout, so an EU project
 * can silently ship data to the wrong region.
 */
export const hostSuffixGuard =
  (suffix: string): UrlGuard =>
  (url) => {
    try {
      return new URL(url).hostname.endsWith(suffix)
        ? true
        : `host is not ${suffix} — refusing to export outside the expected region`;
    } catch {
      return `malformed URL: ${url}`;
    }
  };

/** Convenience guard for PostHog's EU Cloud. */
export const euRegionGuard: UrlGuard = hostSuffixGuard('eu.i.posthog.com');
