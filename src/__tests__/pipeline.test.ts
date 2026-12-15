import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { SeverityNumber, logs, trace } from '@opentelemetry/api';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace';
import { PostHogSpanProcessor } from '@posthog/ai/otel';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createObservability } from '../index';
import { RedactingLogRecordProcessor } from '../logs/redacting-processor';
import { createRedactor } from '../redaction';
import type { Observability, ObservabilityConfig, Redaction } from '../types';

const TOKEN = 'q3Vb7Xn2Kd9LmP4sR8tW1yZ6aC0eG5hJ-kN_oQ2uV7x';
const EMAIL = 'jana.novak@example.sk';

/** A realistic host policy: drop content by key, rewrite secrets by value. */
const redact: Redaction = {
  attribute: (key, value) => {
    if (key.startsWith('gen_ai.input.') || key.startsWith('gen_ai.output.')) return undefined;
    return typeof value === 'string' ? scrub(value) : value;
  },
  text: (value) => scrub(value),
};

function scrub(value: string): string {
  return value.replaceAll(TOKEN, ':token').replaceAll(EMAIL, '<email>');
}

let observability: Observability | undefined;

afterEach(async () => {
  // Providers are process-global; each test starts from none.
  await observability?.shutdown();
  observability = undefined;
  // The OTel globals accept one registration per process; without this, every
  // test after the first would see the first test's shut-down provider.
  trace.disable();
  logs.disable();
});

const start = (config: Partial<ObservabilityConfig>): Observability => {
  observability = createObservability({ serviceName: 'test', exporters: [], ...config });
  return observability;
};

describe('host span processors', () => {
  it('receive spans with no OTLP trace target configured at all', async () => {
    // A host that sends LLM spans to PostHog and nothing else must not need a
    // dummy traces exporter to get a tracer provider.
    const exporter = new InMemorySpanExporter();
    const obs = start({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

    await obs.withSpan('step', async () => undefined);

    expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual(['step']);
  });

  it('see children nested under their parent, like any exporter', async () => {
    const exporter = new InMemorySpanExporter();
    const obs = start({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

    await obs.withSpan('parent', () => obs.withSpan('child', async () => undefined));

    const [child, parent] = exporter.getFinishedSpans();
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
  });

  it('do not receive a span the trace filter dropped', async () => {
    // One decision, one meaning: "not worth exporting" covers every destination.
    const exporter = new InMemorySpanExporter();
    const obs = start({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
      traceFilter: { ignoreSpan: (span) => span.name === 'noise' },
    });

    await obs.withSpan('noise', async () => undefined);
    await obs.withSpan('signal', async () => undefined);

    expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual(['signal']);
  });

  it('are drained by flush()', async () => {
    const forceFlush = vi.fn(async () => undefined);
    const processor: SpanProcessor = {
      onStart: () => {},
      onEnd: () => {},
      forceFlush,
      shutdown: async () => undefined,
    };
    const obs = start({ spanProcessors: [processor] });

    await obs.flush();

    expect(forceFlush).toHaveBeenCalled();
  });

  it('one throwing processor does not cost the others their span', async () => {
    const exporter = new InMemorySpanExporter();
    const broken: SpanProcessor = {
      onStart: () => {},
      onEnd: () => {
        throw new Error('vendor processor bug');
      },
      forceFlush: async () => undefined,
      shutdown: async () => undefined,
    };
    const obs = start({ spanProcessors: [broken, new SimpleSpanProcessor({ exporter })] });

    await obs.withSpan('step', async () => undefined);

    expect(exporter.getFinishedSpans()).toHaveLength(1);
  });
});

describe('redaction before export', () => {
  const exportedWith = async (
    run: (obs: Observability) => Promise<void>,
    extra: Partial<ObservabilityConfig> = {}
  ): Promise<ReadableSpan[]> => {
    const exporter = new InMemorySpanExporter();
    const obs = start({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
      redact,
      ...extra,
    });
    await run(obs);
    return exporter.getFinishedSpans();
  };

  it('rewrites the name and attributes, and drops what the hook drops', async () => {
    const [span] = await exportedWith((obs) =>
      obs.withSpan(`GET /xrays/${TOKEN}`, async () => undefined, {
        attributes: {
          'url.path': `/xrays/${TOKEN}`,
          'gen_ai.input.messages': '[{"role":"user","content":"Bella, born 2019"}]',
          'gen_ai.usage.input_tokens': 1834,
        },
      })
    );

    expect(span?.name).toBe('GET /xrays/:token');
    expect(span?.attributes).toEqual({
      'url.path': '/xrays/:token',
      'gen_ai.usage.input_tokens': 1834,
    });
  });

  it('reaches the exception message and stack trace, which live on an event', async () => {
    // The leak most often missed: `recordException` puts the error text on the
    // `exception` event's attributes, and the status message repeats it.
    const [span] = await exportedWith(async (obs) => {
      await obs
        .withSpan('notify', async () => {
          const error = new Error(`fetch /xrays/${TOKEN} failed for ${EMAIL}`);
          error.stack = `Error: ${error.message}\n    at notify (reading.ts:312:9)`;
          throw error;
        })
        .catch(() => undefined);
    });

    const serialized = JSON.stringify({ events: span?.events, status: span?.status });
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain(EMAIL);
    const exception = span?.events.find((event) => event.name === 'exception');
    expect(exception?.attributes?.['exception.message']).toBe(
      'fetch /xrays/:token failed for <email>'
    );
    expect(String(exception?.attributes?.['exception.stacktrace'])).toContain(
      'at notify (reading.ts:312:9)'
    );
    expect(span?.status.message).toBe('fetch /xrays/:token failed for <email>');
  });

  it('leaves identity, timing and parentage intact', async () => {
    const spans = await exportedWith((obs) =>
      obs.withSpan(`outer ${TOKEN}`, () => obs.withSpan('inner', async () => undefined))
    );
    const [inner, outer] = spans;

    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
    expect(outer?.duration).toEqual(expect.any(Array));
    expect(outer?.instrumentationScope.name).toBe('@er1c/observability');
    expect(outer?.resource.attributes['service.name']).toBe('test');
  });

  it('fails closed: a throwing hook drops the value and reports once', async () => {
    const onDiagnostic = vi.fn();
    const [span] = await exportedWith(
      (obs) =>
        obs.withSpan('step', async () => undefined, {
          attributes: { secret: TOKEN, other: 'also unsafe' },
        }),
      {
        onDiagnostic,
        redact: {
          attribute: () => {
            throw new Error('bad pattern');
          },
        },
      }
    );

    expect(span?.attributes).toEqual({});
    const reports = onDiagnostic.mock.calls.filter(([, message]) =>
      String(message).includes('redact hook threw')
    );
    expect(reports).toHaveLength(1);
  });
});

describe('redaction of log records', () => {
  it('rewrites the body and every attribute, including the stack', () => {
    const exporter = new InMemoryLogRecordExporter();
    const provider = new LoggerProvider({
      processors: [
        new RedactingLogRecordProcessor(
          [new SimpleLogRecordProcessor({ exporter })],
          createRedactor(redact, () => {})
        ),
      ],
    });

    provider.getLogger('test').emit({
      severityNumber: SeverityNumber.ERROR,
      body: `reading ${TOKEN} could not be sent to ${EMAIL}`,
      attributes: { error_stack: `Error: ${EMAIL}\n    at send (mail.ts:1:1)`, attempt: 2 },
    });

    const [record] = exporter.getFinishedLogRecords();
    expect(record?.body).toBe('reading :token could not be sent to <email>');
    expect(record?.attributes).toEqual({
      error_stack: 'Error: <email>\n    at send (mail.ts:1:1)',
      attempt: 2,
    });
  });
});

describe('with PostHog’s LLM analytics processor', () => {
  /** A stand-in for PostHog's ingest: records each OTLP/JSON body it receives. */
  const fakeIngest = async () => {
    const bodies: Array<{ path: string; body: string }> = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        bodies.push({ path: request.url ?? '', body });
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      host: `http://127.0.0.1:${port}`,
      bodies,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  it('gets the redacted span, and only the AI ones, when flushed', async () => {
    const ingest = await fakeIngest();
    try {
      const obs = start({
        redact,
        spanProcessors: [new PostHogSpanProcessor({ projectToken: 'phc_test', host: ingest.host })],
      });

      await obs.withSpan('xray.read', async () =>
        obs.withSpan(`chat ${TOKEN}`, async () => undefined, {
          attributes: {
            'gen_ai.operation.name': 'chat',
            'gen_ai.request.model': 'anthropic/claude-sonnet-5.5',
            'gen_ai.output.messages': '[{"role":"assistant","content":"Bella, born 2019"}]',
            note: `reading for ${EMAIL}`,
          },
        })
      );
      // The Workflow-step pattern: awaited, not left to the background.
      await obs.flush();

      expect(ingest.bodies.map((b) => b.path)).toEqual(['/i/v0/ai/otel']);
      const body = ingest.bodies[0]?.body ?? '';
      expect(body).toContain('anthropic/claude-sonnet-5.5');
      expect(body).toContain('chat :token');
      // PostHog keeps AI spans only; the plain parent never reaches it.
      expect(body).not.toContain('xray.read');
      expect(body).not.toContain(TOKEN);
      expect(body).not.toContain(EMAIL);
      expect(body).not.toContain('Bella');
    } finally {
      await ingest.close();
    }
  });
});

describe('flush()', () => {
  it('resolves once the work is sent, without waiting out the timeout', async () => {
    const exporter = new InMemorySpanExporter();
    const obs = start({
      flushTimeoutMs: 10_000,
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    await obs.withSpan('step', async () => undefined);

    const startedAt = Date.now();
    await obs.flush();

    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('gives up at flushTimeoutMs when a destination hangs, and does not reject', async () => {
    // A Workflow step awaiting this must not stall on a slow collector.
    const hanging: SpanProcessor = {
      onStart: () => {},
      onEnd: () => {},
      forceFlush: () => new Promise<void>(() => {}),
      shutdown: async () => undefined,
    };
    const obs = start({ flushTimeoutMs: 50, spanProcessors: [hanging] });

    const startedAt = Date.now();
    await expect(obs.flush()).resolves.toBeUndefined();

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('does not reject when a destination fails', async () => {
    const failing: SpanProcessor = {
      onStart: () => {},
      onEnd: () => {},
      forceFlush: async () => {
        throw new Error('collector unreachable');
      },
      shutdown: async () => undefined,
    };
    const obs = start({ spanProcessors: [failing] });

    await expect(obs.flush()).resolves.toBeUndefined();
  });

  it('leaves no timer behind once it has finished', async () => {
    // A pending timeout would keep a Node script alive for the rest of
    // flushTimeoutMs after its last line.
    vi.useFakeTimers();
    try {
      const obs = start({ flushTimeoutMs: 60_000 });
      await obs.flush();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('global registration', () => {
  it('says so when another tracer provider got there first', () => {
    // Libraries reach a pipeline only through the global; losing that race
    // silently reads as "the library emits nothing".
    trace.setGlobalTracerProvider(new TracerProvider());
    const onDiagnostic = vi.fn();

    start({
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
      onDiagnostic,
    });

    expect(onDiagnostic).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('global tracer provider was already registered')
    );
  });
});

describe('next to a library that brings its own, older @opentelemetry/api', () => {
  it('receives that library’s spans, nested under ours', async () => {
    // `@ai-sdk/otel` depends on `@opentelemetry/api` 1.9.1 directly rather than
    // as a peer, so an app on this package has two API copies. A 1.9 copy
    // accepts a global registered by 1.10 (same major, older minor), so the
    // AI SDK's spans land in this pipeline and find their parent.
    const olderApi = await import('otel-api-1-9');
    const exporter = new InMemorySpanExporter();
    const obs = start({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

    await obs.withSpan('xray.read', async () => {
      olderApi.trace.getTracer('ai').startActiveSpan('ai.generateText', (span) => span.end());
    });

    const [ai, ours] = exporter.getFinishedSpans();
    expect(ai?.name).toBe('ai.generateText');
    expect(ai?.parentSpanContext?.spanId).toBe(ours?.spanContext().spanId);
  });
});
