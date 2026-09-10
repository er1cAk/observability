import type { SpanProcessor } from '@opentelemetry/sdk-trace-base';

/** Derived from the interface so the signatures cannot drift from the SDK's. */
type OnStartArgs = Parameters<SpanProcessor['onStart']>;
type OnEndArgs = Parameters<SpanProcessor['onEnd']>;

/**
 * Makes flushing nobody's job, for spans.
 *
 * The reasoning is the same as `SelfFlushingLogRecordProcessor`: batched
 * telemetry lives in memory until the batch fills or a timer fires, and
 * serverless runtimes freeze the process the moment they respond, so the timer
 * usually never runs and the queue dies silently. Requiring every entry point
 * to remember an explicit flush is a design that reliably loses data — this
 * codebase forgot it for server actions, then background jobs, then three HTTP
 * routes.
 *
 * Spans differ from log records in one way that matters. A log record is
 * complete the moment it is emitted, but a span is only exportable once it has
 * *ended* — so the flush hangs off `onEnd`, never `onStart`. Scheduling from
 * `onStart` would flush a batch that does not yet contain the span whose start
 * triggered it, and the interesting span — the slow one still running — would
 * be the one left behind.
 */
export class SelfFlushingSpanProcessor implements SpanProcessor {
  private flushScheduled = false;

  constructor(
    private readonly inner: SpanProcessor,
    private readonly scheduleBackgroundWork: (promise: Promise<unknown>) => void
  ) {}

  onStart(...args: OnStartArgs): void {
    this.inner.onStart(...args);
  }

  onEnd(...args: OnEndArgs): void {
    this.inner.onEnd(...args);
    this.scheduleFlush();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  /**
   * One flush per invocation, not one per span — a request that produces a
   * dozen DB spans would otherwise queue a dozen exports of the same batch.
   *
   * The flag clears when the flush settles, so work that continues after the
   * first drain still gets a second one.
   */
  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;

    const flushing = this.inner
      .forceFlush()
      .catch(() => {
        // Never break the caller for telemetry.
      })
      .finally(() => {
        this.flushScheduled = false;
      });

    this.scheduleBackgroundWork(flushing);
  }
}
