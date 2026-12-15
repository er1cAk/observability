/**
 * One pipeline per isolate, built on first use from `env` (bindings exist only
 * inside an invocation). LLM spans also go to PostHog's LLM analytics, after
 * the same redaction as everything else.
 */
import { createObservability } from '@er1c/observability';
import type { Observability } from '@er1c/observability';
import { cloudflarePreset } from '@er1c/observability/presets/cloudflare';
import { posthogExporters } from '@er1c/observability/presets/posthog';
import { PostHogSpanProcessor } from '@posthog/ai/otel';

import { redact } from '../shared/redaction';

export interface Env {
  POSTHOG_HOST: string;
  POSTHOG_PROJECT_TOKEN: string;
  ENVIRONMENT: string;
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
    serviceName: 'jobs',
    ...cloudflarePreset({
      versionMetadata: env.CF_VERSION_METADATA,
      environment: env.ENVIRONMENT,
    }),
    exporters: posthogExporters({
      host: env.POSTHOG_HOST,
      apiKey: env.POSTHOG_PROJECT_TOKEN,
      signals: ['logs', 'traces'],
    }),
    spanProcessors: [
      new PostHogSpanProcessor({
        projectToken: env.POSTHOG_PROJECT_TOKEN,
        host: env.POSTHOG_HOST,
        // Belt and braces: PostHog strips content too; `redact` already did.
        privacyMode: true,
      }),
    ],
    redact,
  }));
