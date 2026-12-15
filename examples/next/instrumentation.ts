/**
 * Next.js calls `register()` once per server process, before any request.
 * (In an app this file is `instrumentation.ts` at the project root, or in
 * `src/`.)
 */
import { propagation } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

export async function register(): Promise<void> {
  // The package targets Node (and workerd); skip Next's edge runtime.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  // Next.js opens the request's root span itself and continues an incoming
  // `traceparent` through the *global* propagator. Registering one is what
  // makes a browser-started trace (docs/client.md) carry on here.
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());

  await import('./observability');
}
