/**
 * The pipeline for a self-hosted Next.js app (on Vercel, use `vercelPreset()`
 * in place of the scheduler line; see examples/vercel). Everything it is
 * configured with comes from examples/shared/observability.config.ts.
 */
import { createObservability } from '@er1c/observability';
import { nextScheduler } from '@er1c/observability/adapters/next';
import { nodePreset } from '@er1c/observability/presets/node';

import { observabilityOptions } from '../shared/observability.config';

export const observability = createObservability({
  ...nodePreset(),
  // `after()`: flush once the response is sent, without delaying it.
  scheduleBackgroundWork: nextScheduler,
  ...observabilityOptions(process.env, 'web'),
  traceFilter: {
    // Whole traces nobody reads: health checks, static redirects.
    ignorePath: (path) => path === '/api/health',
  },
});
