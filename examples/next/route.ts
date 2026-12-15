/**
 * A Next.js route handler (`app/api/readings/route.ts` in an app): a span per
 * unit of work, attributes found mid-flight, logs, and the browser's PostHog
 * ids on the span.
 */
import { withRouteTelemetry } from '@er1c/observability/adapters/next';

import { browserIdsFrom } from '../shared/browser-ids';
import { observability } from './observability';

const log = observability.createLogger('readings');

const loadReading = async (id: string): Promise<{ id: string; images: number } | undefined> =>
  id.startsWith('xread_') ? { id, images: 3 } : undefined;

export const GET = withRouteTelemetry(observability, async (request: Request) => {
  const id = new URL(request.url).searchParams.get('id') ?? '';

  return observability.withSpan(
    'readings.get',
    async (record) => {
      // Known only now: which browser session asked.
      record(browserIdsFrom(request.headers));

      const reading = await observability.withSpan('db.readings.find', () => loadReading(id), {
        attributes: { 'db.system.name': 'postgresql' },
      });
      if (!reading) {
        log.info('reading not found', { reading_id: id });
        return Response.json({ error: 'not found' }, { status: 404 });
      }

      record({ 'app.reading.images': reading.images });
      return Response.json(reading);
    },
    { attributes: { 'app.reading.id': id } }
  );
});
