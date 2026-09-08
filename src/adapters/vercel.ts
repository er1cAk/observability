import { waitUntil } from '@vercel/functions';

import { noopScheduler } from './noop';
import type { ScheduleBackgroundWork } from '../types';

/**
 * Keeps the function alive until telemetry has flushed, without delaying the
 * response. Vercel freezes the process the moment it responds, so this is what
 * makes batched export survive.
 *
 * `waitUntil` throws outside a Vercel request scope (build, local dev, tests),
 * so this degrades to a detached promise rather than failing.
 */
export const vercelScheduler: ScheduleBackgroundWork = (promise) => {
  try {
    waitUntil(promise);
  } catch {
    noopScheduler(promise);
  }
};
