/**
 * One pipeline per isolate, built on first use from `env`: variables and
 * secrets are bindings that exist only inside an invocation. Everything it is
 * configured with comes from examples/shared/observability.config.ts.
 */
import { createObservability } from '@er1c/observability';
import type { Observability } from '@er1c/observability';
import { cloudflarePreset } from '@er1c/observability/presets/cloudflare';

import { observabilityOptions } from '../shared/observability.config';

export interface Env {
  // Variables (wrangler.jsonc `vars`) and secrets (`wrangler secret put`,
  // `.dev.vars` locally). See .dev.vars.example.
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_HEADERS?: string;
  OTEL_RESOURCE_ATTRIBUTES?: string;
  POSTHOG_PROJECT_TOKEN?: string;
  POSTHOG_HOST?: string;
  CF_VERSION_METADATA: WorkerVersionMetadata;
  READINGS: Queue<ReadingJob>;
  READING_WORKFLOW: Workflow<ReadingParams>;
}

export interface ReadingJob {
  readingId: string;
  /** The producer's span, so the consumer continues its trace. */
  traceparent?: string;
}

export interface ReadingParams {
  readingId: string;
  /** The request that started the run; see docs/async.md for when to carry it. */
  traceparent?: string;
}

let observability: Observability | undefined;

export const getObservability = (env: Env): Observability =>
  (observability ??= createObservability({
    ...cloudflarePreset({ versionMetadata: env.CF_VERSION_METADATA }),
    ...observabilityOptions(env, 'jobs'),
  }));
