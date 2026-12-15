import type { Context } from '@opentelemetry/api';
import type { LogRecordProcessor, ReadWriteLogRecord } from '@opentelemetry/sdk-logs';

import type { Redactor } from '../redaction';

/**
 * A redacted view of a log record, for the same reasons spans get one (see
 * `traces/redacting-processor.ts`): the record stays as written, and the
 * exporters read the overrides.
 *
 * Only a string body is rewritten, through `text`. This package's logger only
 * ever emits strings; a structured body from another emitter passes through,
 * which the README states rather than leaving to be discovered.
 */
const redactRecord = (record: ReadWriteLogRecord, redactor: Redactor): ReadWriteLogRecord =>
  Object.create(record, {
    attributes: { value: redactor.attributes(record.attributes, 'log'), enumerable: true },
    ...(typeof record.body === 'string'
      ? { body: { value: redactor.text(record.body), enumerable: true } }
      : {}),
  }) as ReadWriteLogRecord;

/**
 * Logs' counterpart to `RedactingSpanProcessor`: one point every record passes
 * before any exporter receives it. Logs carry the same leaks spans do — an
 * error's message and stack are attributes here too (`error_stack`, or the
 * SDK's `exception.*`) — so a redaction that covered spans only would read as
 * a guarantee and not be one.
 */
export class RedactingLogRecordProcessor implements LogRecordProcessor {
  constructor(
    private readonly inner: readonly LogRecordProcessor[],
    private readonly redactor?: Redactor
  ) {}

  onEmit(record: ReadWriteLogRecord, context?: Context): void {
    const view = this.redactor ? redactRecord(record, this.redactor) : record;
    for (const processor of this.inner) {
      try {
        processor.onEmit(view, context);
      } catch {
        // Never break the host for telemetry.
      }
    }
  }

  async forceFlush(): Promise<void> {
    await Promise.allSettled(this.inner.map((processor) => processor.forceFlush()));
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(this.inner.map((processor) => processor.shutdown()));
  }
}
