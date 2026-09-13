import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';

/** Derived from the interface so the signatures cannot drift from the SDK's. */
type OnStartArgs = Parameters<SpanProcessor['onStart']>;

/**
 * Drops individual finished spans before they reach the exporter.
 *
 * The companion to the sampler, for the case the sampler cannot serve. A
 * sampler decides before a span exists, so refusing one there refuses its
 * children too — right for "this whole request is noise", wrong for "this one
 * span is noise but the work beneath it is not". Framework plumbing is the
 * second kind: `build component tree` is worthless, yet it sits directly above
 * spans that matter. So the decision is made here, at `onEnd`, where exactly
 * one span is discarded and the rest of the trace is untouched.
 *
 * `onEnd` also happens to be the only place a span is fully formed. Next.js
 * assigns its final name in a `finally` block after the request completes, so
 * anything matching on names has to run after the span ends, not before it
 * starts.
 *
 * `onStart` is forwarded unconditionally and never filtered: it is how
 * processors observe a span opening, and suppressing it would change behaviour
 * beyond what gets exported. Only the handoff in `onEnd` is withheld.
 *
 * One rule for whoever writes the predicate: **drop leaves, or drop whole
 * subtrees.** Discarding a span whose children are kept leaves those children
 * pointing at a `parent_span_id` that was never exported, and a backend that
 * renders traces as a tree may hide them entirely — turning a cost saving into
 * silently missing telemetry.
 */
export class FilteringSpanProcessor implements SpanProcessor {
  constructor(
    private readonly inner: SpanProcessor,
    /** Returns true for spans that must not be exported. */
    private readonly ignoreSpan: (span: ReadableSpan) => boolean
  ) {}

  onStart(...args: OnStartArgs): void {
    this.inner.onStart(...args);
  }

  onEnd(span: ReadableSpan): void {
    // A predicate that throws must not take the request with it — telemetry
    // never breaks the host. Failing open (exporting) is the safer default:
    // the cost of one extra span is money, the cost of a swallowed span is a
    // debugging session with a hole in it.
    try {
      if (this.ignoreSpan(span)) return;
    } catch {
      // Fall through and export.
    }
    this.inner.onEnd(span);
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
}
