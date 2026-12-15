/**
 * A Vercel Function (`api/readings.ts` in a project): the preset brings
 * `waitUntil` scheduling, the environment, the commit as version, and a level
 * that is `debug` on previews and `info` in production.
 */
import { createObservability } from '@er1c/observability';
import { nodePreset } from '@er1c/observability/presets/node';
import { vercelPreset } from '@er1c/observability/presets/vercel';

import { browserIdsFrom } from '../shared/browser-ids';
import { observabilityOptions } from '../shared/observability.config';
import { continueTrace } from '../shared/trace-context';

// Module scope: one pipeline per function instance, reused across requests.
const observability = createObservability({
  ...nodePreset(),
  ...vercelPreset(),
  // After the preset: OTEL_* variables win over the preset's guesses.
  ...observabilityOptions(process.env, 'readings-api'),
});

export async function GET(request: Request): Promise<Response> {
  return continueTrace(request.headers.get('traceparent'), () =>
    observability.withSpan('readings.list', async (record) => {
      record(browserIdsFrom(request.headers));
      observability.createLogger('readings').info('listed', { count: 0 });
      return Response.json([]);
    })
  );
}
