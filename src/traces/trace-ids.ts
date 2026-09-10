/**
 * Deriving trace identity from an existing job ID.
 *
 * Some work spans several process invocations with no shared memory between
 * them. Inngest is the example here: it re-runs a workflow's function body from
 * the top at every step boundary, in a new process, so an ambient trace context
 * cannot survive and there is nothing to propagate through.
 *
 * The usual fixes are to persist trace context on a row or thread a
 * `traceparent` through every event payload. Neither is necessary when the work
 * already has a stable UUID: a UUID is 128 bits, which is exactly the width of
 * an OTel trace ID. Every invocation can therefore *derive* the same trace ID
 * from the job ID it already receives, with no propagation at all.
 *
 * The useful side effect is that identity runs both ways — a job row maps to
 * its trace, and a trace maps back to the row that produced it.
 */

/** Hex chars in an OTel trace ID (16 bytes) and span ID (8 bytes). */
const TRACE_ID_CHARS = 32;
const SPAN_ID_CHARS = 16;

const INVALID_TRACE_ID = '0'.repeat(TRACE_ID_CHARS);
const INVALID_SPAN_ID = '0'.repeat(SPAN_ID_CHARS);

const HEX_ONLY = /^[0-9a-f]+$/;

/**
 * Convert a UUID to an OTel trace ID, or return undefined if it cannot be one.
 *
 * Returns undefined rather than throwing or substituting a random ID: a caller
 * that passes something unexpected should fall back to normal random tracing,
 * not lose the span and not silently get an unrelated trace.
 */
export const traceIdFromUuid = (uuid: string): string | undefined => {
  const hex = uuid.replace(/-/g, '').toLowerCase();

  if (hex.length !== TRACE_ID_CHARS) return undefined;
  if (!HEX_ONLY.test(hex)) return undefined;
  // The all-zero ID is reserved by the spec as "invalid" and is dropped by
  // collectors rather than rejected loudly.
  if (hex === INVALID_TRACE_ID) return undefined;

  return hex;
};

/**
 * The root span ID for a derived trace.
 *
 * This span is never emitted — it is a *remote parent*, the same shape a trace
 * takes when it crosses a service boundary and the caller's span lives
 * elsewhere. Every invocation derives it identically, so steps recorded by
 * different processes attach to one common root instead of becoming separate
 * traces.
 */
export const rootSpanIdFromTraceId = (traceId: string): string | undefined => {
  if (traceId.length !== TRACE_ID_CHARS || !HEX_ONLY.test(traceId)) return undefined;

  const spanId = traceId.slice(0, SPAN_ID_CHARS);
  return spanId === INVALID_SPAN_ID ? undefined : spanId;
};

/** A trace identity derived from a job ID, ready to be turned into a SpanContext. */
export interface DerivedTraceIdentity {
  traceId: string;
  rootSpanId: string;
}

/**
 * Derive stable trace identity from a job UUID.
 *
 * Returns undefined when the input is not a usable UUID, which callers should
 * treat as "trace this normally" rather than as an error.
 */
export const deriveTraceIdentity = (jobId: string): DerivedTraceIdentity | undefined => {
  const traceId = traceIdFromUuid(jobId);
  if (!traceId) return undefined;

  const rootSpanId = rootSpanIdFromTraceId(traceId);
  if (!rootSpanId) return undefined;

  return { traceId, rootSpanId };
};
