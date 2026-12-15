/**
 * W3C `traceparent` in and out — the one piece of glue the package leaves to
 * the app, because where the value travels (a header, a queue message, a
 * Workflow's params) is the app's business.
 *
 * A local propagator instance rather than a global one: nothing else in the
 * process changes behaviour because this file exists. (Next.js continues an
 * incoming `traceparent` only through the *global* propagator; see
 * examples/next/instrumentation.ts.)
 */
import { ROOT_CONTEXT, context } from '@opentelemetry/api';
import type { Context } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const propagator = new W3CTraceContextPropagator();

const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** The active span as a `traceparent`, to put in a message. Undefined outside a span. */
export const traceparentOf = (from: Context = context.active()): string | undefined => {
  const carrier: Record<string, string> = {};
  propagator.inject(from, carrier, {
    set: (c, key, value) => {
      c[key] = value;
    },
  });
  return carrier.traceparent;
};

/**
 * A context whose remote parent is the span `traceparent` names. A missing or
 * malformed value gives the root context, so the work starts its own trace
 * instead of failing.
 */
export const contextFrom = (traceparent: string | null | undefined): Context =>
  traceparent && TRACEPARENT.test(traceparent)
    ? propagator.extract(
        ROOT_CONTEXT,
        { traceparent },
        { get: (c, key) => c[key as 'traceparent'], keys: (c) => Object.keys(c) }
      )
    : ROOT_CONTEXT;

/** Run `work` as a continuation of `traceparent`: spans it opens become its children. */
export const continueTrace = <T>(traceparent: string | null | undefined, work: () => T): T =>
  context.with(contextFrom(traceparent), work);
