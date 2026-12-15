import { trace } from '@opentelemetry/api';
import type { Tracer } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api';
import type { Logger as OtelLogger } from '@opentelemetry/api';
import type { LoggerProvider } from '@opentelemetry/sdk-logs';
import type { TracerProvider } from '@opentelemetry/sdk-trace';

import { resolveConfig } from './config';
import { buildLoggerProvider } from './logs/provider';
import { createLoggerFactory } from './logger';
import { getRegistered, setRegistered } from './provider-registry';
import { buildTracerProvider } from './traces/provider';
import { createSpanRecorder, createSpanRunner } from './traces/span';
import { createRedactor } from './redaction';
import type { OverridableIdGenerator } from './traces/id-generator';
import type { LogContext, Observability, ObservabilityConfig } from './types';

export { DEFAULT_CONFIG, resolveConfig } from './config';
export { parseLogLevel } from './severity';
export { optionsFromEnv } from './env';
export type { EnvSource, OptionsFromEnv } from './env';
export { deriveTraceIdentity, rootSpanIdFromTraceId, traceIdFromUuid } from './traces/trace-ids';
export type {
  AttributeRecorder,
  ExporterTarget,
  LogContext,
  LogLevel,
  Logger,
  Observability,
  ObservabilityConfig,
  RecordedSpan,
  Redaction,
  RedactionSite,
  ScheduleBackgroundWork,
  SpanOptions,
  TraceFilter,
} from './types';

const LOGGER_PROVIDER_KEY = 'logs.provider';
const TRACER_PROVIDER_KEY = 'traces.provider';
const ID_GENERATOR_KEY = 'traces.id-generator';

/** Instrumentation scope for spans this package emits on the host's behalf. */
const TRACER_SCOPE = '@er1c/observability';

const noopDiagnostic = (): void => {};

/**
 * Build an observability pipeline.
 *
 * Every environment-shaped value is a parameter. The package deliberately never
 * reads `process.env`: in bundled frameworks some variables are inlined at
 * build time, which silently freezes configuration to whatever machine ran the
 * build and makes it unfixable without a rebuild. Resolving config is the
 * host's job.
 */
export const createObservability = (overrides: ObservabilityConfig): Observability => {
  // One merge point. Defaults live in DEFAULT_CONFIG; the host overrides what
  // it cares about and nothing is defaulted at a use site.
  const config = resolveConfig(overrides);
  const onDiagnostic = config.onDiagnostic ?? noopDiagnostic;
  const { scheduleBackgroundWork, flushTimeoutMs, enabled, logLevel: minLevel } = config;

  const loggerCache = new Map<string, OtelLogger>();
  let providerMissingWarned = false;

  const init = (): void => {
    for (const problem of config.configErrors ?? []) onDiagnostic('error', `config: ${problem}`);

    if (!enabled) {
      onDiagnostic('info', 'disabled by configuration — export is off');
      return;
    }
    if (
      getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY) ??
      getRegistered<TracerProvider>(TRACER_PROVIDER_KEY)
    ) {
      return;
    }

    const rejected = config.exporters
      .map((target) => ({ target, verdict: config.urlGuard?.(target.url) ?? true }))
      .filter((entry) => entry.verdict !== true);

    if (rejected.length > 0) {
      for (const entry of rejected) {
        onDiagnostic('error', `refusing target ${entry.target.url}: ${entry.verdict}`);
      }
      return;
    }

    const providerOptions = {
      serviceName: config.serviceName,
      serviceVersion: config.serviceVersion,
      environment: config.environment,
      targets: config.exporters,
      scheduleBackgroundWork,
      onDiagnostic,
      traceFilter: config.traceFilter,
      spanProcessors: config.spanProcessors,
      sampler: config.sampler,
      redactor: config.redact ? createRedactor(config.redact, onDiagnostic) : undefined,
    };

    // Each signal is independent: a host may export logs, traces, or both, and
    // one being unconfigured must not disable the other.
    const provider = buildLoggerProvider(providerOptions);
    const tracerProvider = buildTracerProvider(providerOptions);

    if (!provider && !tracerProvider) {
      onDiagnostic('warn', 'no exporters or span processors configured — export is off');
      return;
    }

    if (provider) {
      setRegistered(LOGGER_PROVIDER_KEY, provider);
      logs.setGlobalLoggerProvider(provider);
    }

    if (tracerProvider) {
      setRegistered(TRACER_PROVIDER_KEY, tracerProvider.provider);
      setRegistered(ID_GENERATOR_KEY, tracerProvider.idGenerator);
      // Also makes the global `trace.getTracer()` live, which is how leaf
      // packages emit spans without depending on this one.
      if (!trace.setGlobalTracerProvider(tracerProvider.provider)) {
        // The API takes one registration per process. When something else got
        // there first, `withSpan` still exports through this pipeline, but
        // spans from libraries — the AI SDK's among them — go to that other
        // provider. Silent, it reads as "the library emits nothing".
        onDiagnostic(
          'warn',
          'a global tracer provider was already registered — spans that libraries ' +
            'emit through trace.getTracer() will not reach this pipeline'
        );
      }
    }

    // Reported on SUCCESS, not only on failure. Silence that means "healthy" is
    // indistinguishable from silence that means "never initialised".
    const targets = config.exporters.map((t) => `${t.signal}→${t.url}`).join(', ');
    const extras =
      (config.spanProcessors?.length ? ` spanProcessors=${config.spanProcessors.length}` : '') +
      (config.redact ? ' redact=on' : '');
    onDiagnostic(
      'info',
      `ready: service=${config.serviceName} version=${config.serviceVersion} ` +
        `env=${config.environment} level=${minLevel} targets=[${targets}]${extras}`
    );
  };

  const resolveOtelLogger = (name: string): OtelLogger | undefined => {
    const provider = getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY);
    if (!provider) {
      if (!providerMissingWarned) {
        providerMissingWarned = true;
        // "Deliberately off" and "unexpectedly broken" must not read the same.
        onDiagnostic(
          enabled ? 'warn' : 'info',
          enabled
            ? 'no logger provider registered — records are being dropped. ' +
                'createObservability() has not run in this process, or ran in a ' +
                'module instance that did not share globalThis.'
            : 'export disabled — records go to host output only'
        );
      }
      return undefined;
    }

    const cached = loggerCache.get(name);
    if (cached) return cached;

    const logger = provider.getLogger(name);
    loggerCache.set(name, logger);
    return logger;
  };

  /**
   * Unlike loggers, no warning fires when this is absent: `withSpan` still
   * times the work and still reports it if slow. A missing tracer degrades the
   * detail available, not the signal itself.
   */
  const resolveTracer = (): Tracer | undefined =>
    getRegistered<TracerProvider>(TRACER_PROVIDER_KEY)?.getTracer(TRACER_SCOPE);

  init();

  const createLogger = createLoggerFactory({
    minLevel,
    resolveOtelLogger,
    onError: config.onError,
    mirror: config.mirror,
  });

  const resolveIdGenerator = (): OverridableIdGenerator | undefined =>
    getRegistered<OverridableIdGenerator>(ID_GENERATOR_KEY);

  const spanRunnerOptions = {
    resolveTracer,
    resolveIdGenerator,
    createLogger: (name: string) => createLogger(name),
    slowThresholdMs: config.slowThresholdMs,
  };

  const withSpan = createSpanRunner(spanRunnerOptions);
  const recordSpan = createSpanRecorder(spanRunnerOptions);

  /**
   * Drain everything now, and resolve once it is sent or `flushTimeoutMs` has
   * passed — whichever comes first. Never rejects.
   *
   * Self-flushing covers ordinary requests. This is for the places where
   * background work is not enough because the caller must not move on until
   * telemetry is out: the end of a Cloudflare Workflow step (a replayed step
   * never runs its body again, so anything still queued is lost), the end of a
   * script, a test asserting on what was exported.
   */
  const flush = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, flushTimeoutMs);
    });
    // The SDK is told the same budget, so an exporter stuck on a slow
    // destination gives up instead of holding a request the race already
    // abandoned.
    const options = { timeoutMillis: flushTimeoutMs };
    try {
      await Promise.race([
        Promise.allSettled([
          getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY)?.forceFlush(options),
          getRegistered<TracerProvider>(TRACER_PROVIDER_KEY)?.forceFlush(options),
          config.onFlush?.(),
        ]),
        timedOut,
      ]);
    } catch {
      // Never break the host for telemetry.
    } finally {
      // Cleared, or a finished flush would still hold a Node process open for
      // the rest of the timeout — a script would hang for three seconds on
      // exit for no reason.
      clearTimeout(timer);
    }
  };

  return {
    createLogger,
    captureError: (error, context, data) => {
      const name = context?.logger ?? 'error';
      // Structured data matters most here: the process-level handlers that call
      // this report failures nobody wrote a catch for, so they have the least
      // context available by definition.
      createLogger(name, context as LogContext).error(
        error instanceof Error ? error : String(error),
        data
      );
    },
    withSpan,
    recordSpan,
    flush,
    shutdown: async (): Promise<void> => {
      const provider = getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY);
      const tracerProvider = getRegistered<TracerProvider>(TRACER_PROVIDER_KEY);
      if (!provider && !tracerProvider) return;
      try {
        // Settled, not `all`: one provider failing to drain must not strand the
        // other, and shutdown usually runs on a signal with little time left.
        await Promise.allSettled([provider?.shutdown(), tracerProvider?.shutdown()]);
        setRegistered(LOGGER_PROVIDER_KEY, undefined);
        setRegistered(TRACER_PROVIDER_KEY, undefined);
        setRegistered(ID_GENERATOR_KEY, undefined);
        loggerCache.clear();
      } catch {
        // Silent fail on shutdown.
      }
    },
    isEnabled: () =>
      enabled &&
      (getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY) !== undefined ||
        getRegistered<TracerProvider>(TRACER_PROVIDER_KEY) !== undefined),
  };
};
