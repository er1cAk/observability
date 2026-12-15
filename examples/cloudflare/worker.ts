/**
 * A Worker with every entry point a job system has: a fetch handler that
 * enqueues, a queue consumer, a Workflow, and a cron trigger. The trace
 * follows the work through each hop.
 */
import { WorkflowEntrypoint } from 'cloudflare:workers';
import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers';

import { flushAfter } from '@er1c/observability/adapters/cloudflare';

import { browserIdsFrom } from '../shared/browser-ids';
import { continueTrace, traceparentOf } from '../shared/trace-context';
import { getObservability } from './observability';
import type { Env, ReadingJob, ReadingParams } from './observability';

export default {
  // Browser → Worker: continue the browser's trace, enqueue with ours.
  fetch: (request, env, ctx) =>
    flushAfter(getObservability(env), ctx, () =>
      continueTrace(request.headers.get('traceparent'), () =>
        getObservability(env).withSpan('readings.submit', async (record) => {
          record(browserIdsFrom(request.headers));
          const readingId = crypto.randomUUID();
          await getObservability(env).withSpan('queue.send', () =>
            // Captured inside the send span: the consumer becomes its child.
            env.READINGS.send({ readingId, traceparent: traceparentOf() })
          );
          return Response.json({ readingId }, { status: 202 });
        })
      )
    ),

  // Queue → consumer: each message continues the trace that sent it.
  queue: (batch, env, ctx) =>
    flushAfter(getObservability(env), ctx, async () => {
      const obs = getObservability(env);
      for (const message of batch.messages) {
        await continueTrace(message.body.traceparent, () =>
          obs.withSpan(
            'readings.consume',
            async () => {
              await env.READING_WORKFLOW.create({
                // A UUID id: the Workflow derives its trace from it.
                id: message.body.readingId,
                params: { readingId: message.body.readingId, traceparent: traceparentOf() },
              });
              message.ack();
            },
            { attributes: { 'messaging.message.id': message.id } }
          )
        );
      }
    }),

  // Cron: no caller, so each run is its own trace; fan-out carries it on.
  scheduled: (controller, env, ctx) =>
    flushAfter(getObservability(env), ctx, () =>
      getObservability(env).withSpan(
        'cron.sweep',
        async () => {
          await env.READINGS.send({ readingId: crypto.randomUUID(), traceparent: traceparentOf() });
        },
        { attributes: { 'app.cron': controller.cron } }
      )
    ),
} satisfies ExportedHandler<Env, ReadingJob>;

/**
 * Steps re-run from the top after a restart, so every step:
 * - joins the trace derived from the instance id (`traceFrom`), and
 * - flushes after its span has ended, before `step.do` returns.
 */
export class ReadingWorkflow extends WorkflowEntrypoint<Env, ReadingParams> {
  override async run(event: WorkflowEvent<ReadingParams>, step: WorkflowStep): Promise<void> {
    const obs = getObservability(this.env);
    // A step, so a re-entered run reads the original start, not a new one.
    const startedAt = await step.do('start', async () => Date.now());
    const traced = <T>(name: string, work: () => Promise<T>): Promise<T> =>
      obs.withSpan(name, work, {
        traceFrom: event.instanceId,
        // Where the run came from, without becoming that trace's child.
        attributes: { 'app.caller.traceparent': event.payload.traceparent },
      });

    const draft = await step.do('draft', async () => {
      const result = await traced('reading.draft', () => callModel(event.payload.readingId));
      await obs.flush();
      return result;
    });

    await step.do('store', async () => {
      await traced('reading.store', async () => void draft);
      await obs.flush();
    });

    await step.do('close trace', async () => {
      // The trace's real root, with the ids the steps already point at.
      obs.recordSpan('reading.run', {
        startedAt,
        endedAt: Date.now(),
        traceFrom: event.instanceId,
        asRoot: true,
      });
      await obs.flush();
    });
  }
}

/** Stands in for an AI SDK call; with telemetry on, its spans nest under the step's. */
async function callModel(readingId: string): Promise<string> {
  return `draft for ${readingId}`;
}
