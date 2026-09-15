import type { Logger as OtelLogger } from '@opentelemetry/api-logs';

import { SEVERITY_NUMBER, SEVERITY_ORDER, SEVERITY_TEXT } from './severity';
import type { ErrorHandler, LogContext, LogLevel, LogMirror, Logger } from './types';

/** Oversized records cause the whole export batch to be rejected, not just the record. */
const MAX_STACK_CHARS = 8_192;

const truncateStack = (stack: string | undefined): string | undefined => {
  if (!stack) return undefined;
  return stack.length > MAX_STACK_CHARS
    ? `${stack.slice(0, MAX_STACK_CHARS)}\n… [truncated ${stack.length - MAX_STACK_CHARS} chars]`
    : stack;
};

/**
 * Flatten to valid attribute values. Keys with no value are omitted entirely —
 * an explicit `undefined` is not a valid OTel attribute and is dropped or
 * rejected downstream.
 */
const flattenAttributes = (
  data: Record<string, unknown>
): Record<string, string | number | boolean> => {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    } else {
      result[key] = JSON.stringify(value);
    }
  }
  return result;
};

interface LoggerFactoryOptions {
  minLevel: LogLevel;
  resolveOtelLogger: (name: string) => OtelLogger | undefined;
  onError?: ErrorHandler;
  /** Console output belongs to the host, not the library. */
  mirror?: LogMirror;
}

/**
 * Tracks Error objects already handed to `onError` so a handler that both logs
 * and rethrows does not report the same error twice.
 */
const reportedErrors = new WeakSet<Error>();

export const createLoggerFactory = (options: LoggerFactoryOptions) => {
  const threshold = SEVERITY_ORDER[options.minLevel];

  return (name: string, contextOrGetter?: LogContext | (() => LogContext)): Logger => {
    const prefix = `[${name}]`;

    const getContext = (): LogContext => {
      if (!contextOrGetter) return {};
      return typeof contextOrGetter === 'function' ? contextOrGetter() : contextOrGetter;
    };

    const emit = (level: LogLevel, message: string, data?: Record<string, unknown>): void => {
      if (SEVERITY_ORDER[level] < threshold) return;

      try {
        const otelLogger = options.resolveOtelLogger(name);
        if (!otelLogger) return;

        const ctx = getContext();
        // Identity fields are frequently absent (public actions, background
        // work); spreading them unconditionally reintroduces undefined values.
        const attributes: Record<string, string | number | boolean> = {
          logger_name: name,
          ...(ctx.userId ? { user_id: ctx.userId } : {}),
          ...(ctx.organizationId ? { organization_id: ctx.organizationId } : {}),
          ...(ctx.projectId ? { project_id: ctx.projectId } : {}),
          ...(data ? flattenAttributes(data) : {}),
        };

        otelLogger.emit({
          severityNumber: SEVERITY_NUMBER[level],
          severityText: SEVERITY_TEXT[level],
          body: message,
          attributes,
        });
      } catch {
        // Telemetry must never break the caller.
      }
    };

    const write = (level: LogLevel, message: string, data?: Record<string, unknown>): void => {
      options.mirror?.(level, prefix, message, data);
      emit(level, message, data);
    };

    const handleError = (error: Error | string, data?: Record<string, unknown>): void => {
      const isErrorObject = error instanceof Error;
      const message = isErrorObject ? error.message : error;

      // Hand over the Error itself: hosts print stacks to their log drain, and
      // a message-only line makes a crash look trivial.
      options.mirror?.('error', prefix, message, data, isErrorObject ? error : undefined);

      emit('error', message, {
        ...(isErrorObject
          ? { error_type: error.constructor.name, error_stack: truncateStack(error.stack) }
          : {}),
        ...data,
      });

      if (isErrorObject && options.onError && !reportedErrors.has(error)) {
        reportedErrors.add(error);
        try {
          options.onError(error, { ...getContext(), logger: name });
        } catch {
          // Never break the caller for telemetry.
        }
      }
    };

    const info = (message: string, data?: Record<string, unknown>): void =>
      write('info', message, data);

    return {
      log: info,
      info,
      debug: (message, data) => write('debug', message, data),
      warn: (message, data) => write('warn', message, data),
      error: handleError,
    };
  };
};
