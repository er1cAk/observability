/**
 * The Worker the workerd tests run: the package wired the way the README tells
 * a host to wire it — one pipeline per isolate, built lazily from `env`, the
 * Cloudflare preset's scheduler, and `flushAfter` / an awaited `flush()` at
 * the ends of invocations.
 *
 * It imports the package's *source*, bundled by the Workers Vitest integration
 * with workerd's resolve conditions — the same conditions a Worker build uses —
 * so `@opentelemetry/*` resolve to the builds a deployed Worker gets.
 */
import { WorkflowEntrypoint } from 'cloudflare:workers';
import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers';

import { createObservability, optionsFromEnv } from '../../src/index';
import type { Observability } from '../../src/index';
import { flushAfter } from '../../src/adapters/cloudflare';
import { cloudflarePreset } from '../../src/presets/cloudflare';

export interface Env {
  /** The fake collector, for the test's own control calls. */
  COLLECTOR_URL: string;
  /** The same URL as the standard variable, read by optionsFromEnv. */
  OTEL_EXPORTER_OTLP_ENDPOINT: string;
  STEPS: Workflow;
}

export const SECRET = 'q3Vb7Xn2Kd9LmP4sR8tW1yZ6aC0eG5hJ-kN_oQ2uV7x';

let observability: Observability | undefined;

/** Built on first use: `env` only exists inside an invocation. */
export const getObservability = (env: Env): Observability =>
  (observability ??= createObservability({
    ...cloudflarePreset({ environment: 'test' }),
    onDiagnostic: () => {},
    // Bindings, not process.env: the Workers path of the helper.
    ...optionsFromEnv(env, { serviceName: 'workerd-test' }),
    redact: { text: (value) => value.replaceAll(SECRET, ':token') },
  }));

/** Two spans, one inside the other, across an await, plus a log record. */
const handleNested = async (env: Env): Promise<Response> => {
  const obs = getObservability(env);
  await obs.withSpan('request', async () => {
    await scheduler.wait(1);
    await obs.withSpan(`child ${SECRET}`, async () => {
      obs.createLogger('handler').info(`handled ${SECRET}`);
    });
  });
  return new Response('ok');
};

export class Steps extends WorkflowEntrypoint<Env, { label: string }> {
  override async run(
    event: WorkflowEvent<{ label: string }>,
    step: WorkflowStep
  ): Promise<boolean[]> {
    const obs = getObservability(this.env);
    const sentBeforeReturn: boolean[] = [];
    for (const name of ['first', 'second']) {
      sentBeforeReturn.push(
        await step.do(name, async () => {
          await obs.withSpan(`step.${name}`, async () => undefined, {
            traceFrom: event.instanceId,
          });
          // After the span has ended, before step.do returns: a replayed step
          // skips its body, and with it any later chance to send these spans.
          // Flushing *inside* withSpan would send everything but this span.
          await obs.flush();
          // Proof for the test: the collector already has this step's span.
          const received = await fetch(`${this.env.COLLECTOR_URL}/_received`);
          return (await received.text()).includes(`step.${name}`);
        })
      );
    }
    return sentBeforeReturn;
  }
}

export default {
  fetch: (request, env, ctx) =>
    flushAfter(getObservability(env), ctx, async () => {
      const { pathname } = new URL(request.url);
      if (pathname === '/nested') return handleNested(env);
      return new Response('not found', { status: 404 });
    }),

  queue: (batch, env, ctx) =>
    flushAfter(getObservability(env), ctx, async () => {
      const obs = getObservability(env);
      for (const message of batch.messages) {
        await obs.withSpan('queue.message', async () => message.ack(), {
          attributes: { message_id: message.id },
        });
      }
    }),
} satisfies ExportedHandler<Env, unknown>;
