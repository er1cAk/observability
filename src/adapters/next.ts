/**
 * Imported with the explicit `.js` extension on purpose.
 *
 * `next` ships no `exports` map, so under Node's ESM resolver the bare
 * specifier `next/server` cannot be resolved — extension guessing only applies
 * to relative paths. Inside a bundler it works either way, which is why this
 * went unnoticed while the package was consumed as TypeScript source: the host's
 * bundler resolved it. Published as ESM, it broke the moment anything imported
 * this adapter *outside* a bundler — a consumer's unit tests, a script, a
 * standalone worker.
 */
import { after } from 'next/server.js';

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
