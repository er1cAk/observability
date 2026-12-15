/**
 * THE configuration module: every option the pipeline takes, built once, from
 * the environment. Runtime entry files add their preset and nothing else:
 *
 *   createObservability({ ...nodePreset(), ...observabilityOptions(process.env, 'web') })   // Node
 *   createObservability({ ...cloudflarePreset(…), ...observabilityOptions(env, 'jobs') })   // Workers
 *
 * No key, host or endpoint is written here or anywhere else in code. They come
 * from the standard OTEL_* variables (`optionsFromEnv`) and a few app variables
 * below; see docs/getting-started.md for the table. On Workers `env` is the
 * bindings object, on Node `process.env` — this module takes either.
 */
import { optionsFromEnv, parseLogLevel } from '@er1c/observability';
import type { EnvSource, ObservabilityConfig } from '@er1c/observability';
import { hostSuffixGuard } from '@er1c/observability/presets/posthog';
import { PostHogSpanProcessor } from '@posthog/ai/otel';

import { redact } from './redaction';

const read = (env: EnvSource, name: string): string | undefined => {
  const value = (env as Record<string, unknown>)[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
};

/**
 * PostHog LLM analytics, when its project token is configured. Its own
 * variables rather than parsing OTEL_EXPORTER_OTLP_HEADERS: the processor
 * wants the bare token and host, and may point at a different project.
 */
const llmProcessors = (env: EnvSource): NonNullable<ObservabilityConfig['spanProcessors']> => {
  const projectToken = read(env, 'POSTHOG_PROJECT_TOKEN');
  const host = read(env, 'POSTHOG_HOST');
  return projectToken && host
    ? [new PostHogSpanProcessor({ projectToken, host, privacyMode: true })]
    : [];
};

export const observabilityOptions = (env: EnvSource, serviceName: string): ObservabilityConfig => {
  const allowedHostSuffix = read(env, 'OTEL_ALLOWED_HOST_SUFFIX');
  return {
    ...optionsFromEnv(env, { serviceName }),
    logLevel: parseLogLevel(read(env, 'LOG_LEVEL')),
    // Data residency: refuse any endpoint outside this suffix, e.g. eu.i.posthog.com.
    ...(allowedHostSuffix ? { urlGuard: hostSuffixGuard(allowedHostSuffix) } : {}),
    spanProcessors: llmProcessors(env),
    redact,
  };
};
