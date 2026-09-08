import type { LogRecordProcessor } from '@opentelemetry/sdk-logs';

import type { ScheduleBackgroundWork } from '../types';

/** Derived from the interface so this file needs no direct `@opentelemetry/api` dependency. */
type OnEmitArgs = Parameters<LogRecordProcessor['onEmit']>;

/**
 * Makes flushing nobody's job.
 *
 * Batched records live in memory until the batch fills, a timer fires, or
 * something calls `forceFlush`. Serverless runtimes freeze the process the
 * instant they respond, so the timer usually never runs and the queue dies with
 * it — silently, with no error.
 *
 * Requiring each entry point to remember an explicit flush is a design that
 * reliably loses data: in this codebase it was forgotten for server actions,
 * then for background jobs, then for three HTTP routes. This processor removes
 * the obligation — the first record of an invocation schedules one flush
 * through the host's background-work mechanism, so entry points that do not
 * exist yet are covered too.
 */
export class SelfFlushingLogRecordProcessor implements LogRecordProcessor {
  private flushScheduled = false;

  constructor(
    private readonly inner: LogRecordProcessor,
    private readonly scheduleBackgroundWork: ScheduleBackgroundWork
  ) {}

  onEmit(...args: OnEmitArgs): void {
    this.inner.onEmit(...args);
    this.scheduleFlush();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  /**
   * One flush per invocation, not one per record — otherwise a job logging nine
   * lines would queue nine exports of the same batch.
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
