import type { SeverityNumber } from '@opentelemetry/api-logs';

/** Severity levels this package understands, lowest first. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  userId?: string;
  organizationId?: string;
  projectId?: string;
  [key: string]: unknown;
}

export interface Logger {
  log: (message: string, data?: Record<string, unknown>) => void;
  debug: (message: string, data?: Record<string, unknown>) => void;
  warn: (message: string, data?: Record<string, unknown>) => void;
  error: (error: Error | string, data?: Record<string, unknown>) => void;
}

/** A plain OTLP target. Vendor presets produce these; the core knows nothing else. */
export interface ExporterTarget {
  signal: 'logs' | 'traces' | 'metrics';
  url: string;
  headers?: Record<string, string>;
}

/**
 * How the host runs work after a response has been sent.
 *
 * This is the entire platform seam. Serverless runtimes freeze the process the
 * moment they respond, so batched telemetry must be drained through whatever
 * mechanism the platform provides — `waitUntil` on Vercel, `after()` in
 * Next.js, a detached promise anywhere else.
 */
export type ScheduleBackgroundWork = (promise: Promise<unknown>) => void;

/**
 * Where the package reports its own state.
 *
 * A library must not own the host's output, so nothing here calls `console`
 * directly. Wiring this up is strongly encouraged: telemetry that cannot report
 * its own health is undebuggable.
 */
export type DiagnosticHandler = (level: 'info' | 'warn' | 'error', message: string) => void;

/**
 * Mirrors every record to the host's own output, regardless of export level.
 *
 * Platform log drains (Vercel, CloudWatch, journald) read stdout/stderr, so
 * dropping console output would blind the host even while export succeeds.
 * The host decides the format; the package never calls `console` itself.
 */
export type LogMirror = (
  level: LogLevel,
  prefix: string,
  message: string,
  data?: Record<string, unknown>,
  /** The original Error when there was one, so hosts can print a stack. */
  error?: unknown
) => void;

/** Optional vendor hook for richer error capture alongside the OTel record. */
export type ErrorHandler = (error: unknown, context: LogContext & { logger: string }) => void;

/**
 * Guards the destination URL. Return `true` to allow, or a string explaining
 * the refusal. Used for data-residency rules.
 */
export type UrlGuard = (url: string) => true | string;

export interface ObservabilityConfig {
  serviceName: string;
  serviceVersion?: string;
  environment?: string;
  /** Master switch. When false the package is inert but still returns loggers. */
  enabled?: boolean;
  /**
   * Minimum severity exported. Defaults to `info` — see DEFAULT_CONFIG.
   *
   * Validate host input with `parseLogLevel` before passing it: an unparseable
   * value should be reported by the host, not silently coerced here.
   */
  logLevel?: LogLevel;
  exporters: ExporterTarget[];
  urlGuard?: UrlGuard;
  scheduleBackgroundWork?: ScheduleBackgroundWork;
  onDiagnostic?: DiagnosticHandler;
  onError?: ErrorHandler;
  /** Mirror records to host output. Independent of the export threshold. */
  mirror?: LogMirror;
  /** Flushed alongside the OTel providers — e.g. a vendor SDK with its own queue. */
  onFlush?: () => Promise<void>;
  /** Milliseconds before a flush gives up. Never blocks the host indefinitely. */
  flushTimeoutMs?: number;
}

export interface Observability {
  createLogger: (name: string, context?: LogContext | (() => LogContext)) => Logger;
  captureError: (
    error: unknown,
    context?: LogContext & { logger?: string },
    data?: Record<string, unknown>
  ) => void;
  flush: () => Promise<void>;
  shutdown: () => Promise<void>;
  isEnabled: () => boolean;
}

export type SeverityMap = Record<LogLevel, SeverityNumber>;
