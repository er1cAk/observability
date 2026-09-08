import type { ScheduleBackgroundWork } from '../types';

/**
 * Runs the work detached from any request lifecycle.
 *
 * Correct for long-lived processes (containers, local dev, test runners) where
 * nothing freezes between requests. On serverless platforms prefer the adapter
 * for that platform — a detached promise there may not survive the freeze.
 */
export const noopScheduler: ScheduleBackgroundWork = (promise) => {
  void promise.catch(() => {});
};
