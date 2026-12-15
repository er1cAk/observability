import type { Context } from '@opentelemetry/api';
import type { ReadableSpan, Span, SpanProcessor, TimedEvent } from '@opentelemetry/sdk-trace';

import type { Redactor } from '../redaction';

/**
 * A redacted view of a finished span.
 *
 * A view, not a mutation: the span object belongs to the SDK, and other
 * holders of it — a test's in-memory exporter, a debugger — should see what
 * was actually recorded. The view inherits everything from the span through
 * its prototype (ids, times, resource, `spanContext()`), and overrides only the
 * fields that can carry text. PostHog's own processor builds its views the same
 * way, so the two compose.
 */
export const redactSpan = (span: ReadableSpan, redactor: Redactor): ReadableSpan => {
  const redactEvent = (event: TimedEvent): TimedEvent => ({
    ...event,
    name: redactor.text(event.name),
    ...(event.attributes ? { attributes: redactor.attributes(event.attributes, 'event') } : {}),
  });

  return Object.create(span, {
    name: { value: redactor.text(span.name), enumerable: true },
    attributes: { value: redactor.attributes(span.attributes, 'span'), enumerable: true },
    // Exception messages and stack traces live here, as attributes of the
    // `exception` event — not on the span. Redacting attributes alone would
    // leave the most likely leak untouched.
    events: { value: span.events.map(redactEvent), enumerable: true },
    links: {
      value: span.links.map((link) =>
        link.attributes
          ? { ...link, attributes: redactor.attributes(link.attributes, 'link') }
          : link
      ),
      enumerable: true,
    },
    status: {
      value: span.status.message
        ? { ...span.status, message: redactor.text(span.status.message) }
        : span.status,
      enumerable: true,
    },
  }) as ReadableSpan;
};

/**
 * The single point every finished span passes on its way out.
 *
 * It fans out to the package's own exporters and to the host's
 * `spanProcessors`, and hands each of them the same redacted view. Putting the
 * rewrite in front of the fan-out, rather than asking each destination to
 * redact for itself, is what makes the guarantee hold for destinations this
 * package has never heard of: there is no path to an exporter that skips it.
 *
 * `onStart` is forwarded with the live span, unredacted. The span is still
 * being written at that point, so there is nothing final to redact, and
 * exporters read spans at `onEnd` only. A processor that copies attributes
 * out at `onStart` is outside what this can protect.
 */
export class RedactingSpanProcessor implements SpanProcessor {
  constructor(
    private readonly inner: readonly SpanProcessor[],
    /** Absent when the host configured no `redact`: spans pass through untouched. */
    private readonly redactor?: Redactor
  ) {}

  onStart(span: Span, parentContext: Context): void {
    for (const processor of this.inner) processor.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    const view = this.redactor ? redactSpan(span, this.redactor) : span;
    for (const processor of this.inner) {
      // One destination throwing must not cost the others their span.
      try {
        processor.onEnd(view);
      } catch {
        // Never break the host for telemetry.
      }
    }
  }

  async forceFlush(): Promise<void> {
    // Settled, not `all`: one destination failing to drain must not strand
    // the rest.
    await Promise.allSettled(this.inner.map((processor) => processor.forceFlush()));
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(this.inner.map((processor) => processor.shutdown()));
  }
}
