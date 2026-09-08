import { logs } from '@opentelemetry/api-logs';
import type { Logger as OtelLogger } from '@opentelemetry/api-logs';
import type { LoggerProvider } from '@opentelemetry/sdk-logs';

import { buildLoggerProvider } from './logs/provider';
import { createLoggerFactory } from './logger';
import { getRegistered, setRegistered } from './provider-registry';
import { parseLogLevel } from './severity';
import type { LogContext, LogLevel, Observability, ObservabilityConfig } from './types';

export type {
  ExporterTarget,
  LogContext,
  LogLevel,
  Logger,
  Observability,
  ObservabilityConfig,
  ScheduleBackgroundWork,
} from './types';

const LOGGER_PROVIDER_KEY = 'logs.provider';
const DEFAULT_FLUSH_TIMEOUT_MS = 3000;

/** Detached promise — correct for long-lived processes and safe everywhere. */
const defaultSchedule = (promise: Promise<unknown>): void => {
  void promise.catch(() => {});
};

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
export const createObservability = (config: ObservabilityConfig): Observability => {
  const onDiagnostic = config.onDiagnostic ?? noopDiagnostic;
  const scheduleBackgroundWork = config.scheduleBackgroundWork ?? defaultSchedule;
  const flushTimeoutMs = config.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
  const minLevel: LogLevel = parseLogLevel(config.logLevel) ?? 'info';
  const enabled = config.enabled ?? true;

  const loggerCache = new Map<string, OtelLogger>();
  let providerMissingWarned = false;

  const init = (): void => {
    if (!enabled) {
      onDiagnostic('info', 'disabled by configuration — export is off');
      return;
    }
    if (getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY)) return;

    const rejected = config.exporters
      .map((target) => ({ target, verdict: config.urlGuard?.(target.url) ?? true }))
      .filter((entry) => entry.verdict !== true);

    if (rejected.length > 0) {
      for (const entry of rejected) {
        onDiagnostic('error', `refusing target ${entry.target.url}: ${entry.verdict}`);
      }
      return;
    }

    const provider = buildLoggerProvider({
      serviceName: config.serviceName,
      serviceVersion: config.serviceVersion,
      environment: config.environment,
      targets: config.exporters,
      scheduleBackgroundWork,
      onDiagnostic,
    });

    if (!provider) {
      onDiagnostic('warn', 'no log exporters configured — export is off');
      return;
    }

    setRegistered(LOGGER_PROVIDER_KEY, provider);
    logs.setGlobalLoggerProvider(provider);

    // Reported on SUCCESS, not only on failure. Silence that means "healthy" is
    // indistinguishable from silence that means "never initialised".
    const targets = config.exporters.map((t) => `${t.signal}→${t.url}`).join(', ');
    onDiagnostic(
      'info',
      `ready: service=${config.serviceName} version=${config.serviceVersion ?? 'unknown'} ` +
        `env=${config.environment ?? 'unknown'} level=${minLevel} targets=[${targets}]`
    );
  };

  const resolveOtelLogger = (name: string): OtelLogger | undefined => {
    const provider = getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY);
    if (!provider) {
      if (!providerMissingWarned) {
        providerMissingWarned = true;
        onDiagnostic(
          'warn',
          'no logger provider registered — records are being dropped. ' +
            'createObservability() has not run in this process, or ran in a module ' +
            'instance that did not share globalThis.'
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

  init();

  const createLogger = createLoggerFactory({
    minLevel,
    resolveOtelLogger,
    onError: config.onError,
    mirror: config.mirror,
  });

  const flush = async (): Promise<void> => {
    try {
      await Promise.race([
        Promise.allSettled([
          getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY)?.forceFlush(),
          config.onFlush?.(),
        ]),
        new Promise<void>((resolve) => setTimeout(resolve, flushTimeoutMs)),
      ]);
    } catch {
      // Never break the host for telemetry.
    }
  };

  return {
    createLogger,
    captureError: (error, context) => {
      const name = context?.logger ?? 'error';
      createLogger(name, context as LogContext).error(
        error instanceof Error ? error : String(error)
      );
    },
    flush,
    shutdown: async (): Promise<void> => {
      const provider = getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY);
      if (!provider) return;
      try {
        await provider.shutdown();
        setRegistered(LOGGER_PROVIDER_KEY, undefined);
        loggerCache.clear();
      } catch {
        // Silent fail on shutdown.
      }
    },
    isEnabled: () => enabled && getRegistered<LoggerProvider>(LOGGER_PROVIDER_KEY) !== undefined,
  };
};
