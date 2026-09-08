import { after } from 'next/server';

import { noopScheduler } from './noop';
import type { ScheduleBackgroundWork } from '../types';

/**
 * Defers the flush until after the response is sent.
 *
 * `after()` is only valid inside a request scope, so this degrades to a
 * detached promise elsewhere.
 */
export const nextScheduler: ScheduleBackgroundWork = (promise) => {
  try {
    after(() => promise);
  } catch {
    noopScheduler(promise);
  }
};
