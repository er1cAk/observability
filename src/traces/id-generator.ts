import { RandomIdGenerator } from '@opentelemetry/sdk-trace-base';
import type { IdGenerator } from '@opentelemetry/sdk-trace-base';

export interface ForcedIds {
  traceId: string;
  spanId: string;
}

/**
 * Lets one span be created with predetermined IDs.
 *
 * Work that spans several process invocations derives its trace ID from a job
 * UUID, and each invocation attaches its spans to a *remote parent* whose ID is
 * derived the same way. That parent is real as far as the children are
 * concerned, but nothing ever emits it — so the trace has no span flagged as
 * its root, and PostHog's span query returns only root spans by default. The
 * whole workflow would be queryable by trace ID and invisible everywhere else.
 *
 * The fix is to emit that root for real, once, when the run finishes and its
 * true start and end times are known. That requires creating a span with the
 * exact IDs the children already point at, and the OTel API has no per-span ID
 * override — the provider's `IdGenerator` is the documented seam.
 *
 * Arming is a one-shot, and the span is created synchronously while armed, so
 * there is no window in which an unrelated span could pick up the forced IDs.
 */
export class OverridableIdGenerator implements IdGenerator {
  private readonly random = new RandomIdGenerator();
  private forced: ForcedIds | undefined;

  /**
   * Run `create` with the next generated IDs forced to `ids`.
   *
   * Takes the callback rather than exposing arm/disarm so the window cannot be
   * left open by an early return or a throw.
   */
  withForcedIds<T>(ids: ForcedIds, create: () => T): T {
    this.forced = ids;
    try {
      return create();
    } finally {
      this.forced = undefined;
    }
  }

  generateTraceId = (): string => this.forced?.traceId ?? this.random.generateTraceId();

  generateSpanId = (): string => this.forced?.spanId ?? this.random.generateSpanId();
}
