/**
 * A plain Node HTTP server: long-lived, so the default scheduler is right and
 * flushing matters only at shutdown.
 */
import { createServer } from 'node:http';

import { createObservability } from '@er1c/observability';
import { nodePreset } from '@er1c/observability/presets/node';

import { redact } from '../shared/redaction';
import { continueTrace } from '../shared/trace-context';

const observability = createObservability({
  serviceName: 'api',
  serviceVersion: process.env.APP_VERSION,
  environment: process.env.APP_ENV,
  ...nodePreset(),
  exporters: [
    { signal: 'traces', url: 'http://localhost:4318/v1/traces' },
    { signal: 'logs', url: 'http://localhost:4318/v1/logs' },
  ],
  redact,
  // A vendor error tracker beside the OTel record, called once per Error.
  onError: (error, context) => {
    reportToErrorTracker(error, context.logger);
  },
});

const log = observability.createLogger('http');

const server = createServer((request, response) => {
  const traceparent = request.headers.traceparent;
  // Continue the caller's trace when it sent one; otherwise start a new one.
  void continueTrace(typeof traceparent === 'string' ? traceparent : undefined, () =>
    observability
      .withSpan(
        `${request.method} ${request.url?.split('?')[0]}`,
        async (record) => {
          try {
            const body = await handle(request.url ?? '/');
            record({ 'http.response.status_code': 200 });
            response.writeHead(200).end(body);
          } catch (error: unknown) {
            // Logged with stack, reported to onError, and the span (rethrown
            // below) is marked failed with the exception event.
            log.error(error instanceof Error ? error : String(error), { path: request.url });
            response.writeHead(500).end();
            throw error;
          }
        },
        { attributes: { 'http.request.method': request.method ?? 'GET' } }
      )
      .catch(() => undefined)
  );
});

server.listen(3000);

// Long-lived processes still lose the last batch on exit without this.
process.on('SIGTERM', () => {
  server.close();
  void observability.shutdown().finally(() => process.exit(0));
});

async function handle(path: string): Promise<string> {
  return observability.withSpan('handle', async () => `you asked for ${path}`);
}

function reportToErrorTracker(error: unknown, logger: string): void {
  void error;
  void logger;
}
