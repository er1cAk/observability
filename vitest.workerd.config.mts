import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * The same package, run inside workerd rather than Node.
 *
 * `nodejs_compat` is the one requirement the package places on a Worker: the
 * trace pipeline nests spans through `AsyncLocalStorage`. The tests run
 * without it would not be testing a supported setup.
 */
export default defineConfig({
  plugins: [
    cloudflareTest(({ inject }) => ({
      main: './test/workerd/worker.ts',
      miniflare: {
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat'],
        bindings: {
          COLLECTOR_URL: inject<string>('collectorUrl'),
          OTEL_EXPORTER_OTLP_ENDPOINT: inject<string>('collectorUrl'),
        },
        workflows: { STEPS: { name: 'steps', className: 'Steps' } },
        queueConsumers: { jobs: {} },
      },
    })),
  ],
  test: {
    name: '@er1c/observability (workerd)',
    include: ['test/workerd/**/*.test.ts'],
    globalSetup: ['test/workerd/collector.ts'],
  },
});
