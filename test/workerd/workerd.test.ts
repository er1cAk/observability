import { SELF, createExecutionContext, createMessageBatch, env, getQueueResult } from 'cloudflare:test';
import { describe, expect, inject, it } from 'vitest';

import worker, { SECRET } from './worker';
import type { Env } from './worker';
import type { Received } from './collector';

const collector = inject('collectorUrl');
const testEnv = env as unknown as Env;

const received = async (): Promise<Received[]> =>
  (await fetch(`${collector}/_received`)).json<Received[]>();

const control = async (path: '/_hold' | '/_release' | '/_reset'): Promise<void> => {
  await fetch(`${collector}${path}`, { method: 'POST' });
};

/** Poll the collector until `done` holds, or fail after `timeoutMs`. */
const waitFor = async (
  done: (bodies: Received[]) => boolean,
  timeoutMs = 5_000
): Promise<Received[]> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const bodies = await received();
    if (done(bodies)) return bodies;
    if (Date.now() > deadline) throw new Error(`collector never got it: ${JSON.stringify(bodies)}`);
    await scheduler.wait(20);
  }
};

interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
}

const spansIn = (bodies: Received[]): OtlpSpan[] =>
  bodies
    .filter((b) => b.path === '/v1/traces')
    .flatMap((b) =>
      (
        JSON.parse(b.body) as {
          resourceSpans: Array<{ scopeSpans: Array<{ spans: OtlpSpan[] }> }>;
        }
      ).resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans))
    );

const logBodies = (bodies: Received[]): string[] =>
  bodies
    .filter((b) => b.path === '/v1/logs')
    .flatMap((b) =>
      (
        JSON.parse(b.body) as {
          resourceLogs: Array<{
            scopeLogs: Array<{ logRecords: Array<{ body: { stringValue: string } }> }>;
          }>;
        }
      ).resourceLogs.flatMap((r) =>
        r.scopeLogs.flatMap((s) => s.logRecords.map((l) => l.body.stringValue))
      )
    );

describe('in workerd, with nodejs_compat', () => {
  it('sends the response before the export, then exports traces and logs in the background', async () => {
    await control('/_reset');
    // Every export is held open by the collector. If the response waited on
    // telemetry, this fetch would not return until the release below.
    await control('/_hold');
    try {
      const response = await SELF.fetch('https://worker.test/nested');
      expect(await response.text()).toBe('ok');

      const bodies = await waitFor(
        (b) => spansIn(b).length >= 2 && logBodies(b).length >= 1
      );

      const spans = spansIn(bodies);
      const parent = spans.find((s) => s.name === 'request');
      const child = spans.find((s) => s.name.startsWith('child'));
      // Nested across an await: AsyncLocalStorage works under nodejs_compat.
      expect(child?.parentSpanId).toBe(parent?.spanId);
      expect(child?.traceId).toBe(parent?.traceId);
      // Redacted before export, on both signals.
      expect(child?.name).toBe('child :token');
      expect(logBodies(bodies)).toEqual(['handled :token']);
      expect(JSON.stringify(bodies)).not.toContain(SECRET);
    } finally {
      await control('/_release');
    }
  });

  it('flushes a queue consumer through ctx.waitUntil', async () => {
    await control('/_reset');
    const batch = createMessageBatch('jobs', [
      { id: 'm-1', timestamp: new Date(), attempts: 1, body: {} },
    ]);
    const ctx = createExecutionContext();

    await worker.queue(batch, testEnv, ctx);
    // getQueueResult waits for ctx.waitUntil, as the runtime would.
    const result = await getQueueResult(batch, ctx);

    expect(result.explicitAcks).toEqual(['m-1']);
    const spans = spansIn(await waitFor((b) => spansIn(b).length >= 1));
    expect(spans.map((s) => s.name)).toEqual(['queue.message']);
  });

  it('a Workflow joins its steps into one trace derived from the instance id, sent before each step returns', async () => {
    await control('/_reset');
    const id = crypto.randomUUID();
    const instance = await testEnv.STEPS.create({ id, params: { label: 'run' } });

    const deadline = Date.now() + 10_000;
    let status = await instance.status();
    while (status.status !== 'complete' && status.status !== 'errored') {
      if (Date.now() > deadline) throw new Error(`workflow stuck: ${JSON.stringify(status)}`);
      await scheduler.wait(50);
      status = await instance.status();
    }
    expect(status.status).toBe('complete');
    // Each step saw its own span at the collector before returning.
    expect(status.output).toEqual([true, true]);

    const steps = spansIn(await received()).filter((s) => s.name.startsWith('step.'));
    expect(steps.map((s) => s.name).sort()).toEqual(['step.first', 'step.second']);
    // Both steps on the trace derived from the instance id, under its root.
    const traceId = id.replace(/-/g, '');
    expect(new Set(steps.map((s) => s.traceId))).toEqual(new Set([traceId]));
    expect(new Set(steps.map((s) => s.parentSpanId))).toEqual(new Set([traceId.slice(0, 16)]));
  });
});
