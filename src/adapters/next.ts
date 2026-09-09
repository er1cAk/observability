import { after } from 'next/server';

import { noopScheduler } from './noop';
import type { Observability, ScheduleBackgroundWork } from '../types';

/**
 * Defers work until after the response is sent.
 *
 * Which scheduler to use: `vercelScheduler` (`waitUntil`) on Vercel, this one
 * for Next.js hosts elsewhere, `noopScheduler` for long-lived processes where
 * nothing freezes between requests.
 *
 * `after()` is only valid inside a request scope, so this degrades to a
 * detached promise elsewhere rather than throwing.
 */
export const nextScheduler: ScheduleBackgroundWork = (promise) => {
  try {
    after(() => promise);
  } catch {
    noopScheduler(promise);
  }
};

/**
 * Wrap a route handler so its telemetry is flushed before the function freezes.
 *
 * Self-flushing already covers this automatically; this is the explicit
 * backstop for entry points where the platform's background-work mechanism may
 * be unavailable, and it keeps coverage provable rather than implicit.
 *
 * @example
 * export const POST = withRouteTelemetry(observability, async (req) => { ... });
 */
export const withRouteTelemetry = <TArgs extends unknown[], TResult>(
  observability: Pick<Observability, 'flush'>,
  handler: (...args: TArgs) => Promise<TResult>
): ((...args: TArgs) => Promise<TResult>) => {
  return async (...args: TArgs): Promise<TResult> => {
    try {
      return await handler(...args);
    } finally {
      try {
        after(() => observability.flush());
      } catch {
        // Not in a request scope — nothing to schedule.
      }
    }
  };
};
