/**
 * `waitUntil` imported from the runtime rather than taken from a handler's
 * `ctx`, and that is what lets the pipeline stay one-per-isolate.
 *
 * A Worker's `ExecutionContext` arrives per invocation, as a handler argument,
 * while the providers are built once and shared by every request the isolate
 * serves. A scheduler that captured one `ctx` would hand every later request's
 * flush to a request that had already finished. The runtime's own `waitUntil`
 * resolves the *current* invocation each time it is called, so one scheduler
 * function serves them all — the same shape as `waitUntil` from
 * `@vercel/functions`.
 *
 * https://developers.cloudflare.com/changelog/2025-08-08-add-waituntil-cloudflare-workers/
 */
import { waitUntil } from 'cloudflare:workers';

import { noopScheduler } from './noop';
import type { Observability, ScheduleBackgroundWork } from '../types';

/**
 * Keeps the invocation alive until telemetry has flushed, without delaying the
 * response. Workers stop an invocation's background work once its handler has
 * returned and nothing is pending in `waitUntil`, so this is what makes batched
 * export survive.
 *
 * Outside an invocation — module scope, a unit test in Node — there is no
 * invocation to extend, so this degrades to a detached promise rather than
 * throwing.
 */
export const cloudflareScheduler: ScheduleBackgroundWork = (promise) => {
  try {
    // eslint-disable-next-line -- deliberate: telemetry flush, the platform's background-work primitive
    waitUntil(promise);
  } catch {
    noopScheduler(promise);
  }
};

/** The part of `ExecutionContext` this module uses; a Workflow's `this.ctx` fits too. */
export interface WaitUntil {
  // eslint-disable-next-line -- deliberate: the ExecutionContext method this adapter exists to call
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * Run one invocation, then hand a full flush to `ctx.waitUntil`.
 *
 * Self-flushing already schedules a drain when the first span ends or the
 * first record is written. This is the backstop for what that cannot see: an
 * isolate serves requests concurrently, and the drain is coalesced per
 * processor, so a request that finishes while another request's drain is in
 * flight can have its last spans miss that drain and sit in the queue until
 * something else flushes. One flush at the end of every invocation closes
 * that gap without delaying the response.
 *
 * @example
 * export default {
 *   fetch: (request, env, ctx) => flushAfter(getObservability(env), ctx, () => app.fetch(request, env)),
 *   queue: (batch, env, ctx) => flushAfter(getObservability(env), ctx, () => consume(batch, env)),
 * } satisfies ExportedHandler<Env>;
 */
export const flushAfter = async <T>(
  observability: Pick<Observability, 'flush'>,
  ctx: WaitUntil,
  run: () => Promise<T>
): Promise<T> => {
  try {
    return await run();
  } finally {
    // eslint-disable-next-line -- deliberate: hands the end-of-invocation flush to the platform
    ctx.waitUntil(observability.flush());
  }
};
