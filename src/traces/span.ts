import { SpanStatusCode, TraceFlags, context, trace } from '@opentelemetry/api';
import type { Span, Tracer } from '@opentelemetry/api';

import { deriveTraceIdentity } from './trace-ids';
import type { OverridableIdGenerator } from './id-generator';
import type { AttributeRecorder, Logger, RecordedSpan, SpanOptions } from '../types';

interface SpanRunnerOptions {
  resolveTracer: () => Tracer | undefined;
  resolveIdGenerator?: () => OverridableIdGenerator | undefined;
  createLogger: (name: string) => Logger;
  slowThresholdMs: number;
}

/** Attribute values OTel accepts; anything else is stringified at the edge. */
const toAttributes = (
  data: Record<string, unknown> | undefined
): Record<string, string | number | boolean> => {
  const result: Record<string, string | number | boolean> = {};
  if (!data) return result;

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

/**
 * Build the parent context for a trace whose root lives in another invocation.
 *
 * `isRemote: true` is what tells the SDK this parent was not created here, so
 * it is treated the way a cross-service parent would be rather than as a local
 * span that someone forgot to end.
 */
const remoteParentContext = (jobId: string) => {
  const identity = deriveTraceIdentity(jobId);
  if (!identity) return undefined;

  return trace.setSpanContext(context.active(), {
    traceId: identity.traceId,
    spanId: identity.rootSpanId,
    // Sampling is decided here rather than inherited: there is no upstream
    // sampler to inherit from, and an unsampled remote parent would silently
    // drop the whole workflow.
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
  });
};

/**
 * Run work inside a span, and report it if it was slow.
 *
 * Two sinks on purpose. The span carries the full picture — nesting, timing,
 * where the time actually went — and the slow-threshold warning is a plain log
 * record. That redundancy is deliberate: tracing is the newer, less proven
 * pipeline, and a latency signal that only exists there would disappear
 * entirely if it regressed. The warning also rides the log path that alerting
 * is already wired to.
 */
export const createSpanRunner = (options: SpanRunnerOptions) => {
  const { resolveTracer, createLogger, slowThresholdMs } = options;

  return async <T>(
    name: string,
    run: (record: AttributeRecorder) => Promise<T>,
    spanOptions?: SpanOptions
  ): Promise<T> => {
    const threshold = spanOptions?.slowThresholdMs ?? slowThresholdMs;
    const startedAt = Date.now();

    /**
     * Attributes discovered while the work runs.
     *
     * Some context only exists partway through — a server action knows which
     * user it is for only after authenticating, and authentication is itself
     * work worth timing. Collected here so it reaches the slow warning too,
     * not just the span.
     */
    const discovered: Record<string, unknown> = { ...spanOptions?.attributes };

    const reportIfSlow = (failed: boolean): void => {
      const durationMs = Date.now() - startedAt;
      if (durationMs < threshold) return;

      // Warn, not error: slow is a degradation, and a failure has already been
      // reported through the error path by whoever threw.
      createLogger(name).warn(`slow ${failed ? 'failed ' : ''}operation`, {
        operation: name,
        duration_ms: durationMs,
        threshold_ms: threshold,
        ...discovered,
      });
    };

    const tracer = resolveTracer();

    // Tracing off, or not initialised: still time the work. Slow-detection must
    // not depend on the newer pipeline being healthy.
    if (!tracer) {
      const record: AttributeRecorder = (attributes) => Object.assign(discovered, attributes);
      try {
        const result = await run(record);
        reportIfSlow(false);
        return result;
      } catch (error: unknown) {
        reportIfSlow(spanOptions?.isExpected?.(error) !== true);
        throw error;
      }
    }

    const parentContext = spanOptions?.traceFrom
      ? remoteParentContext(spanOptions.traceFrom)
      : context.active();

    return tracer.startActiveSpan(
      name,
      { attributes: toAttributes(spanOptions?.attributes) },
      parentContext ?? context.active(),
      async (span: Span): Promise<T> => {
        const record: AttributeRecorder = (attributes) => {
          Object.assign(discovered, attributes);
          span.setAttributes(toAttributes(attributes));
        };

        try {
          const result = await run(record);
          span.setStatus({ code: SpanStatusCode.OK });
          reportIfSlow(false);
          return result;
        } catch (error: unknown) {
          if (spanOptions?.isExpected?.(error)) {
            // Control flow, not a failure. Timing still counts — a slow
            // redirect is as bad for a user as a slow response.
            span.setStatus({ code: SpanStatusCode.OK });
            reportIfSlow(false);
            throw error;
          }

          span.recordException(error instanceof Error ? error : String(error));
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.message : String(error),
          });
          reportIfSlow(true);
          throw error;
        } finally {
          // Without this the span never exports and the trace hangs open.
          span.end();
        }
      }
    );
  };
};

/**
 * Record a span for work that has already finished.
 *
 * `withSpan` cannot express two of the cases this codebase needs. A database
 * query is handed to the driver synchronously and only observed when it
 * settles, so there is nothing to wrap. And a workflow's true extent is only
 * known once it ends, in a different process from the one that began it.
 *
 * Both are the same shape: known start, known end, nothing to run.
 */
export const createSpanRecorder = (options: SpanRunnerOptions) => {
  const { resolveTracer, resolveIdGenerator } = options;

  return (name: string, recorded: RecordedSpan): void => {
    const tracer = resolveTracer();
    if (!tracer) return;

    const attributes = toAttributes(recorded.attributes);

    const finish = (span: Span): void => {
      if (recorded.error) {
        span.recordException(
          recorded.error instanceof Error ? recorded.error : String(recorded.error)
        );
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message:
            recorded.error instanceof Error ? recorded.error.message : String(recorded.error),
        });
      } else {
        span.setStatus({ code: SpanStatusCode.OK });
      }
      span.end(recorded.endedAt);
    };

    // The trace's real root, emitted with the same IDs its children already
    // point at. Without this the trace has no root span and PostHog's span
    // query — which returns only roots by default — cannot see it at all.
    if (recorded.asRoot && recorded.traceFrom) {
      const identity = deriveTraceIdentity(recorded.traceFrom);
      const idGenerator = resolveIdGenerator?.();

      if (identity && idGenerator) {
        const span = idGenerator.withForcedIds(
          { traceId: identity.traceId, spanId: identity.rootSpanId },
          () =>
            tracer.startSpan(name, {
              startTime: recorded.startedAt,
              attributes,
              // Ignore any ambient parent: this span *is* the root.
              root: true,
            })
        );
        finish(span);
        return;
      }
      // Falls through to an ordinary span rather than dropping the record.
    }

    const parentContext = recorded.traceFrom
      ? (remoteParentContext(recorded.traceFrom) ?? context.active())
      : context.active();

    finish(tracer.startSpan(name, { startTime: recorded.startedAt, attributes }, parentContext));
  };
};
