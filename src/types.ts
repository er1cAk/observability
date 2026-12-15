import type { SeverityNumber } from '@opentelemetry/api';
import type { ReadableSpan, Sampler, SpanProcessor } from '@opentelemetry/sdk-trace';

/** Severity levels this package understands, lowest first. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  userId?: string;
  organizationId?: string;
  projectId?: string;
  [key: string]: unknown;
}

export interface Logger {
  /**
   * Info severity. `log` and `info` are the same call.
   *
   * Both exist because neither name is universal: `console` and this package's
   * original callers use `log`, while pino, winston and most structured loggers
   * use `info`. Offering one and not the other means every consumer discovers
   * the missing half the hard way.
   */
  log: (message: string, data?: Record<string, unknown>) => void;
  /** Info severity. Alias of `log`. */
  info: (message: string, data?: Record<string, unknown>) => void;
  debug: (message: string, data?: Record<string, unknown>) => void;
  warn: (message: string, data?: Record<string, unknown>) => void;
  error: (error: Error | string, data?: Record<string, unknown>) => void;
}

/**
 * A plain OTLP target. Vendor presets produce these; the core knows nothing else.
 *
 * `metrics` is deliberately absent. It was once accepted here and silently
 * ignored — no provider consumed it — which is the one failure this package is
 * built to prevent. Narrowing the type means a metrics target is a compile error
 * rather than a quiet no-op, and re-adding it once it is implemented is a minor
 * version rather than a breaking one.
 */
export interface ExporterTarget {
  signal: 'logs' | 'traces';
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

/**
 * Which spans are worth paying for.
 *
 * Registering a global tracer provider does not only switch on the spans a
 * project writes — it switches on every span its dependencies write. Next.js
 * and better-auth both instrument themselves unconditionally and offer no way
 * to turn it off, and neither charges for the result. So the host needs a way
 * to say what it declines to export.
 *
 * Policy lives with the host, not here: this package has no business knowing
 * which of an application's routes matter. It supplies the two mechanisms and
 * nothing else.
 */
export interface TraceFilter {
  /**
   * Drop the **entire trace** for an inbound request to this path.
   *
   * Evaluated once, at sampling time, against the root server span's requested
   * path with any query string removed. Because the decision happens before the
   * span exists, everything started underneath it is dropped too — including
   * spans from libraries this package knows nothing about. Use it for routes
   * whose traces are never interesting: redirects, health checks, sign-in
   * pages, anything an uptime monitor hits on a timer.
   */
  ignorePath?: (path: string) => boolean;
  /**
   * Drop **one finished span**, leaving the rest of its trace intact.
   *
   * For framework plumbing that sits in the middle of work worth keeping. Match
   * on stable identifiers — `next.span_type` holds Next.js's own enum values,
   * whereas the readable name is cosmetic and gets reworded between releases —
   * and prefer `instrumentationScope.name` to identify the library.
   *
   * Drop leaves, or drop entire subtrees. A dropped span whose children survive
   * orphans them: they point at a parent that was never exported, and a backend
   * that renders traces as a tree may not show them at all.
   */
  ignoreSpan?: (span: ReadableSpan) => boolean;
}

/** Where a value being redacted came from. */
export type RedactionSite = 'span' | 'event' | 'link' | 'log';

/**
 * Rewrites telemetry before it leaves the process.
 *
 * Runs on every finished span and every log record, before any exporter or
 * host-supplied processor receives it — there is no path out that skips it.
 * Two hooks rather than one "rewrite the span" callback, because the hard part
 * of redaction is coverage, not the rewrite: a span carries text in its name,
 * its attributes, its events' names and attributes, its links and its status
 * message, and a hook that was handed the whole span would have to remember
 * all six. Exception messages and stack traces are the case most often
 * forgotten — they are attributes of the `exception` event, not of the span.
 *
 * A hook that throws fails closed: the attribute is dropped, the text replaced
 * by `[redaction failed]`, and `onDiagnostic` told once.
 */
export interface Redaction {
  /**
   * Rewrite one attribute value, or return `undefined` to drop the attribute.
   *
   * Called for span attributes, span event attributes (including
   * `exception.message` and `exception.stacktrace`), span link attributes and
   * log record attributes; `site` says which. Values are what OTel holds: a
   * primitive, an array, or — since API 1.10 — a nested map.
   */
  attribute?: (key: string, value: unknown, site: RedactionSite) => unknown;
  /**
   * Rewrite free text that is not an attribute: span names, event names, span
   * status messages and string log bodies.
   */
  text?: (value: string) => string;
}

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
  /**
   * Above this duration, `withSpan` also emits a WARN log record.
   *
   * Independent of tracing on purpose: the span carries the detail, but the
   * warning rides the older, proven log path that alerting is already wired to,
   * so slow work stays visible even if trace export regresses.
   */
  slowThresholdMs?: number;
  /**
   * Which spans to export. Omitted means every span every dependency emits.
   *
   * Not a default this package will choose for a host: silently discarding
   * telemetry nobody asked to lose is worse than an avoidable bill.
   */
  traceFilter?: TraceFilter;
  /**
   * Your own span processors, fed every span the pipeline exports — for
   * example PostHog's LLM analytics processor (`@posthog/ai/otel`).
   *
   * They sit inside the package's pipeline, not beside it: they receive spans
   * after `traceFilter.ignoreSpan` and after `redact`, alongside the OTLP
   * exporters, and they are flushed by the same self-flushing schedule and by
   * `flush()`. Spans reach them after the package's own exporters.
   *
   * Supplying processors is enough to build a tracer provider, even with no
   * `traces` exporter target.
   */
  spanProcessors?: SpanProcessor[];
  /** Rewrites every span and log record before export. See `Redaction`. */
  redact?: Redaction;
  /**
   * Decides whether a new trace is recorded — a `TraceIdRatioBasedSampler`
   * to keep a fraction, for example. Absent means every trace.
   *
   * It decides **root** spans only. A span with a parent follows the parent's
   * decision, which keeps traces whole: a sampled request never loses its
   * children, and a `traceFrom` Workflow step — whose derived parent is marked
   * sampled — is always kept. `traceFilter.ignorePath` is applied first.
   */
  sampler?: Sampler;
  /**
   * Problems found while building this configuration, reported through
   * `onDiagnostic` as errors when the pipeline starts. `optionsFromEnv` fills
   * it — a malformed or missing variable should be heard at startup, not
   * discovered as an empty dashboard a week later.
   */
  configErrors?: string[];
}

/**
 * Attach context discovered while the work is running.
 *
 * Passed to the function `withSpan` runs, for values that do not exist when the
 * span opens — the authenticated user of a server action, or a row count only
 * known once the query returns.
 */
export type AttributeRecorder = (attributes: Record<string, unknown>) => void;

/** Work that has already finished, described after the fact. */
export interface RecordedSpan {
  /** Epoch milliseconds. */
  startedAt: number;
  /** Epoch milliseconds. */
  endedAt: number;
  attributes?: Record<string, unknown>;
  /** Present when the work failed; sets ERROR status and records the exception. */
  error?: unknown;
  /** A UUID to derive trace identity from, as `SpanOptions.traceFrom` does. */
  traceFrom?: string;
  /**
   * Emit this as the trace's real root, using the derived root span ID.
   *
   * Needed exactly once per derived trace. Without it nothing carries the root
   * flag and PostHog's span query, which returns only roots by default, cannot
   * find the trace at all.
   */
  asRoot?: boolean;
}

/** Per-call overrides for `withSpan`. */
export interface SpanOptions {
  /** Recorded on the span, and on the slow warning if one is emitted. */
  attributes?: Record<string, unknown>;
  /**
   * A UUID identifying work that spans several process invocations — the trace
   * ID is derived from it so every invocation joins one trace without any
   * context being propagated. See `traces/trace-ids.ts`.
   */
  traceFrom?: string;
  /** Overrides the configured `slowThresholdMs` for this call. */
  slowThresholdMs?: number;
  /**
   * Classifies a thrown value as normal control flow rather than a failure.
   *
   * Some frameworks throw to redirect — Next.js does — and recording those as
   * span errors would put a permanent error rate under every action that ends
   * in a redirect, making the number useless for spotting real problems.
   */
  isExpected?: (error: unknown) => boolean;
}

export interface Observability {
  createLogger: (name: string, context?: LogContext | (() => LogContext)) => Logger;
  captureError: (
    error: unknown,
    context?: LogContext & { logger?: string },
    data?: Record<string, unknown>
  ) => void;
  /**
   * Run work inside a span, timing it and reporting it if it was slow.
   *
   * Times the work whether or not tracing is configured, so latency reporting
   * does not depend on the trace pipeline being healthy.
   */
  withSpan: <T>(
    name: string,
    run: (record: AttributeRecorder) => Promise<T>,
    options?: SpanOptions
  ) => Promise<T>;
  /**
   * Record work that has already finished — a settled query, or a run whose
   * true extent was only knowable after the fact.
   */
  recordSpan: (name: string, recorded: RecordedSpan) => void;
  flush: () => Promise<void>;
  shutdown: () => Promise<void>;
  isEnabled: () => boolean;
}

export type SeverityMap = Record<LogLevel, SeverityNumber>;
