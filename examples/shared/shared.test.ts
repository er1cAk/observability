import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { afterEach, describe, expect, it } from 'vitest';

import { createObservability } from '../../src/index';
import type { Observability } from '../../src/index';
import { browserIdsFrom } from './browser-ids';
import { redact, scrub } from './redaction';
import { continueTrace, traceparentOf } from './trace-context';

let obs: Observability | undefined;
afterEach(async () => {
  await obs?.shutdown();
  obs = undefined;
  trace.disable();
});

describe('the bridging the docs rely on', () => {
  it('a traceparent taken in one span continues as the parent elsewhere', async () => {
    const exporter = new InMemorySpanExporter();
    obs = createObservability({
      serviceName: 'test',
      exporters: [],
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    const o = obs;

    const sent = await o.withSpan('queue.send', async () => traceparentOf());
    expect(sent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

    // The consumer side: nothing active but the message's value.
    await continueTrace(sent, () => o.withSpan('consume', async () => undefined));

    const [send, consume] = exporter.getFinishedSpans();
    expect(consume?.spanContext().traceId).toBe(send?.spanContext().traceId);
    expect(consume?.parentSpanContext?.spanId).toBe(send?.spanContext().spanId);
  });

  it('a missing or malformed traceparent starts a new trace instead of failing', async () => {
    const exporter = new InMemorySpanExporter();
    obs = createObservability({
      serviceName: 'test',
      exporters: [],
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    const o = obs;
    await continueTrace('garbage', () => o.withSpan('a', async () => undefined));
    await continueTrace(undefined, () => o.withSpan('b', async () => undefined));
    expect(exporter.getFinishedSpans().every((s) => s.parentSpanContext === undefined)).toBe(true);
  });

  it('reads the PostHog browser ids under PostHog’s span attribute names', () => {
    const headers = new Headers({
      'X-POSTHOG-SESSION-ID': '019b2c1e-6a1f-7c3e-9a51-3f0e2b7d4c11',
      'X-POSTHOG-DISTINCT-ID': 'user_42',
    });
    expect(browserIdsFrom(headers)).toEqual({
      sessionId: '019b2c1e-6a1f-7c3e-9a51-3f0e2b7d4c11',
      posthogDistinctId: 'user_42',
    });
  });
});

describe('the example redaction policy', () => {
  it('scrubs tokens, addresses and query strings', () => {
    expect(scrub('GET /xrays/q3Vb7Xn2Kd9LmP4sR8tW1yZ6aC0eG5hJ-kN_oQ2uV7x')).toBe(
      'GET /xrays/<redacted>'
    );
    expect(scrub('sent to jana.novak@example.sk')).toBe('sent to <email>');
    expect(scrub('https://r2.example/a.jpg?X-Amz-Signature=abc')).toBe(
      'https://r2.example/a.jpg?<redacted>'
    );
  });

  it('keeps ids that join traces: UUIDs, trace ids, traceparents', () => {
    const ids = [
      '019b2c1e-6a1f-7c3e-9a51-3f0e2b7d4c11',
      '3f2504e04f8941d39a0c0305e82c3301',
      '00-3f2504e04f8941d39a0c0305e82c3301-3f2504e04f8941d3-01',
    ];
    for (const id of ids) expect(scrub(id)).toBe(id);
  });

  it('drops content attributes by key', () => {
    expect(redact.attribute?.('gen_ai.input.messages', '[…]', 'span')).toBeUndefined();
    expect(redact.attribute?.('gen_ai.usage.input_tokens', 1834, 'span')).toBe(1834);
  });
});
