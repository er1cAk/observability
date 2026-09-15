import { context } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSpanRecorder, createSpanRunner } from '../traces/span';
import { OverridableIdGenerator } from '../traces/id-generator';
import { buildTracerProvider } from '../traces/provider';
import { deriveTraceIdentity, traceIdFromUuid } from '../traces/trace-ids';
import type { Logger } from '../types';

const noopLogger = (): Logger => ({
  log: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
});

describe('trace identity derived from a job id', () => {
  it('turns a UUID into a well-formed trace id', () => {
    expect(traceIdFromUuid('3f2504e0-4f89-41d3-9a0c-0305e82c3301')).toBe(
      '3f2504e04f8941d39a0c0305e82c3301'
    );
  });

  it('is stable, so separate invocations derive the same trace', () => {
    const jobId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    expect(deriveTraceIdentity(jobId)).toEqual(deriveTraceIdentity(jobId));
  });

  it('rejects the all-zero id the spec reserves as invalid', () => {
    expect(traceIdFromUuid('00000000-0000-0000-0000-000000000000')).toBeUndefined();
  });

  it.each([['not-a-uuid'], [''], ['3f2504e0-4f89-41d3-9a0c-0305e82c33zz']])(
    'returns undefined for %s rather than inventing an id',
    (value) => {
      // Undefined means "trace this normally". Substituting a random id would
      // silently scatter one workflow across unrelated traces.
      expect(traceIdFromUuid(value)).toBeUndefined();
    }
  );
});

describe('span nesting', () => {
  let exporter: InMemorySpanExporter;
  let runner: ReturnType<typeof createSpanRunner>;

  beforeEach(() => {
    // Installs the async context manager as a side effect — the thing under
    // test in the nesting case below.
    buildTracerProvider({
      serviceName: 'test',
      serviceVersion: '0',
      environment: 'test',
      targets: [{ signal: 'traces', url: 'https://example.test/i/v1/traces' }],
      scheduleBackgroundWork: () => {},
      onDiagnostic: () => {},
    });

    exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });

    runner = createSpanRunner({
      resolveTracer: () => provider.getTracer('test'),
      createLogger: noopLogger,
      slowThresholdMs: 2000,
    });
  });

  it('propagates context across an await, so children nest under parents', async () => {
    // The regression this guards: without an async context manager every span
    // silently becomes a root. Nothing errors — you just get a trace list of
    // single-span traces and no waterfall.
    await runner('parent', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      await runner('child', async () => undefined);
    });

    const spans = exporter.getFinishedSpans();
    const parent = spans.find((s) => s.name === 'parent');
    const child = spans.find((s) => s.name === 'child');

    expect(parent).toBeDefined();
    expect(child).toBeDefined();
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(child?.spanContext().traceId).toBe(parent?.spanContext().traceId);
  });

  it('puts a span on the trace derived from a job id', async () => {
    const jobId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

    await runner('step', async () => undefined, { traceFrom: jobId });

    // This is what lets a job row and its trace find each other.
    expect(exporter.getFinishedSpans()[0]?.spanContext().traceId).toBe(
      '3f2504e04f8941d39a0c0305e82c3301'
    );
  });

  it('joins separate invocations of the same job into one trace', async () => {
    const jobId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

    // Two calls with no shared context — the Inngest replay case.
    await runner('step-one', async () => undefined, { traceFrom: jobId });
    await runner('step-two', async () => undefined, { traceFrom: jobId });

    const traceIds = new Set(exporter.getFinishedSpans().map((s) => s.spanContext().traceId));
    expect(traceIds.size).toBe(1);
  });

  it('records the error and rethrows, leaving control flow unchanged', async () => {
    const boom = new Error('boom');

    await expect(runner('failing', async () => Promise.reject(boom))).rejects.toThrow('boom');

    const span = exporter.getFinishedSpans()[0];
    expect(span?.status.code).toBe(2); // SpanStatusCode.ERROR
    expect(span?.events.some((event) => event.name === 'exception')).toBe(true);
  });
});

describe('slow reporting without a tracer', () => {
  it('still warns when the work is slow', async () => {
    // Tracing is the newer pipeline. If latency reporting only existed there,
    // it would vanish entirely whenever traces regressed.
    const warn = vi.fn();
    const runner = createSpanRunner({
      resolveTracer: () => undefined,
      createLogger: () => ({ ...noopLogger(), warn }),
      slowThresholdMs: 0,
    });

    await runner('slow-thing', async () => 'done', { attributes: { action: 'x' } });

    expect(warn).toHaveBeenCalledWith(
      'slow operation',
      expect.objectContaining({ operation: 'slow-thing', action: 'x' })
    );
  });

  it('stays quiet when the work is fast', async () => {
    const warn = vi.fn();
    const runner = createSpanRunner({
      resolveTracer: () => undefined,
      createLogger: () => ({ ...noopLogger(), warn }),
      slowThresholdMs: 60_000,
    });

    await runner('fast-thing', async () => 'done');

    expect(warn).not.toHaveBeenCalled();
  });

  it('returns the value untouched', async () => {
    const runner = createSpanRunner({
      resolveTracer: () => undefined,
      createLogger: noopLogger,
      slowThresholdMs: 2000,
    });

    await expect(runner('thing', async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });
});

describe('context manager', () => {
  it('is installed, not the default no-op', () => {
    buildTracerProvider({
      serviceName: 'test',
      serviceVersion: '0',
      environment: 'test',
      targets: [{ signal: 'traces', url: 'https://example.test/i/v1/traces' }],
      scheduleBackgroundWork: () => {},
      onDiagnostic: () => {},
    });

    // The no-op manager returns the root context regardless of what was set,
    // so a value surviving `with` proves a real one is active.
    const key = Symbol('probe');
    const active = context.active().setValue(key, 'present');
    const seen = context.with(active, () => context.active().getValue(key));

    expect(seen).toBe('present');
  });
});

describe('forced ids for the synthetic root span', () => {
  it('uses the derived ids while armed, and random ones afterwards', () => {
    const generator = new OverridableIdGenerator();
    const forced = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };

    const inside = generator.withForcedIds(forced, () => ({
      traceId: generator.generateTraceId(),
      spanId: generator.generateSpanId(),
    }));

    expect(inside).toEqual(forced);
    // The window must close, or an unrelated span would inherit the workflow's
    // identity and silently join a trace it has nothing to do with.
    expect(generator.generateTraceId()).not.toBe(forced.traceId);
    expect(generator.generateSpanId()).not.toBe(forced.spanId);
  });

  it('closes the window even when the span creation throws', () => {
    const generator = new OverridableIdGenerator();

    expect(() =>
      generator.withForcedIds({ traceId: 'c'.repeat(32), spanId: 'd'.repeat(16) }, () => {
        throw new Error('startSpan failed');
      })
    ).toThrow('startSpan failed');

    expect(generator.generateTraceId()).not.toBe('c'.repeat(32));
  });

  it('emits a root span that the derived children can attach to', () => {
    const exporter = new InMemorySpanExporter();
    const bundle = buildTracerProvider({
      serviceName: 'test',
      serviceVersion: '0',
      environment: 'test',
      targets: [{ signal: 'traces', url: 'https://example.test/i/v1/traces' }],
      scheduleBackgroundWork: () => {},
      onDiagnostic: () => {},
    });
    if (!bundle) throw new Error('expected a tracer provider');

    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
      idGenerator: bundle.idGenerator,
    });

    const recordSpan = createSpanRecorder({
      resolveTracer: () => provider.getTracer('test'),
      resolveIdGenerator: () => bundle.idGenerator,
      createLogger: noopLogger,
      slowThresholdMs: 2000,
    });

    const jobId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    recordSpan('workflow.run', {
      startedAt: 1_000,
      endedAt: 4_000,
      traceFrom: jobId,
      asRoot: true,
    });

    const root = exporter.getFinishedSpans()[0];
    expect(root?.spanContext().traceId).toBe('3f2504e04f8941d39a0c0305e82c3301');
    // The id the step spans in other invocations used as their remote parent.
    expect(root?.spanContext().spanId).toBe('3f2504e04f8941d3');
    // No parent — this is what PostHog's default span query looks for.
    expect(root?.parentSpanContext).toBeUndefined();
    expect(root?.duration).toEqual([3, 0]);
  });
});
