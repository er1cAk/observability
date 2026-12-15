/**
 * The one pipeline for a self-hosted Next.js app (on Vercel, use
 * `vercelPreset()` instead of the scheduler line; see examples/vercel).
 * Imported by `instrumentation.ts` and by any server code that logs or traces.
 */
import { createObservability, parseLogLevel } from '@er1c/observability';
import { nextScheduler } from '@er1c/observability/adapters/next';
import { nodePreset } from '@er1c/observability/presets/node';
import { euRegionGuard, posthogExporters } from '@er1c/observability/presets/posthog';

import { redact } from '../shared/redaction';

export const observability = createObservability({
  serviceName: 'web',
  serviceVersion: process.env.APP_VERSION,
  environment: process.env.APP_ENV,
  logLevel: parseLogLevel(process.env.LOG_LEVEL),
  ...nodePreset(),
  // `after()`: flush once the response is sent, without delaying it.
  scheduleBackgroundWork: nextScheduler,
  exporters: posthogExporters({
    host: 'https://eu.i.posthog.com',
    apiKey: process.env.POSTHOG_PROJECT_TOKEN ?? '',
    signals: ['logs', 'traces'],
  }),
  urlGuard: euRegionGuard,
  redact,
  traceFilter: {
    // Whole traces nobody reads: health checks, static redirects.
    ignorePath: (path) => path === '/api/health',
  },
});
