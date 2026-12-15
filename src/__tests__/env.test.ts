import { trace } from '@opentelemetry/api';
import {
  AlwaysOffSampler,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createObservability, optionsFromEnv } from '../index';
import type { Observability } from '../index';

const POSTHOG = {
  OTEL_EXPORTER_OTLP_ENDPOINT: 'https://eu.i.posthog.com/i',
  OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer%20phc_test',
};

describe('optionsFromEnv', () => {
  it('builds both exporters from the general endpoint, per the spec', () => {
    const options = optionsFromEnv(POSTHOG, { serviceName: 'web' });

    expect(options.exporters).toEqual([
      {
        signal: 'traces',
        url: 'https://eu.i.posthog.com/i/v1/traces',
        headers: { Authorization: 'Bearer phc_test' },
      },
      {
        signal: 'logs',
        url: 'https://eu.i.posthog.com/i/v1/logs',
        headers: { Authorization: 'Bearer phc_test' },
      },
    ]);
    expect(options.serviceName).toBe('web');
    expect(options.configErrors).toBeUndefined();
  });

  it('uses a signal-specific endpoint as given, and its headers win', () => {
    const options = optionsFromEnv(
      {
        ...POSTHOG,
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://collector.example/custom/traces',
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'Authorization=Bearer%20other,x-team=1',
      },
      { serviceName: 'web' }
    );

    expect(options.exporters[0]).toEqual({
      signal: 'traces',
      url: 'https://collector.example/custom/traces',
      headers: { Authorization: 'Bearer other', 'x-team': '1' },
    });
  });

  it('reads the service name, version and environment', () => {
    const options = optionsFromEnv(
      {
        ...POSTHOG,
        OTEL_SERVICE_NAME: 'jobs',
        OTEL_RESOURCE_ATTRIBUTES: 'service.version=v2.0.0,deployment.environment.name=production',
      },
      { serviceName: 'fallback' }
    );

    expect(options).toMatchObject({
      serviceName: 'jobs',
      serviceVersion: 'v2.0.0',
      environment: 'production',
    });
  });

  it('leaves unset values out, so a preset spread before it keeps its own', () => {
    const merged = {
      serviceVersion: 'from-preset',
      environment: 'preview',
      ...optionsFromEnv(POSTHOG, { serviceName: 'web' }),
    };
    expect(merged.serviceVersion).toBe('from-preset');
    expect(merged.environment).toBe('preview');
  });

  it('accepts a Workers env, ignoring bindings that are not strings', () => {
    const env = { ...POSTHOG, READINGS: { send: () => undefined }, RETRIES: 3 };
    expect(optionsFromEnv(env, { serviceName: 'jobs' }).exporters).toHaveLength(2);
  });

  it('OTEL_SDK_DISABLED turns everything off without complaining about the rest', () => {
    // A development machine with no endpoint must not print errors.
    expect(optionsFromEnv({ OTEL_SDK_DISABLED: 'true' }, { serviceName: 'web' })).toEqual({
      serviceName: 'web',
      exporters: [],
      enabled: false,
    });
  });

  it('turns one signal off on purpose with OTEL_<SIGNAL>_EXPORTER=none', () => {
    const options = optionsFromEnv(
      { ...POSTHOG, OTEL_LOGS_EXPORTER: 'none' },
      { serviceName: 'web' }
    );
    expect(options.exporters.map((e) => e.signal)).toEqual(['traces']);
    expect(options.configErrors).toBeUndefined();
  });

  it('reports a missing endpoint instead of silently exporting nothing', () => {
    const options = optionsFromEnv({}, { serviceName: 'web' });
    expect(options.exporters).toEqual([]);
    expect(options.configErrors).toEqual([
      expect.stringContaining('no traces endpoint'),
      expect.stringContaining('no logs endpoint'),
    ]);
  });

  it('reports malformed values without echoing header contents', () => {
    const options = optionsFromEnv(
      {
        OTEL_EXPORTER_OTLP_ENDPOINT: 'not a url',
        OTEL_EXPORTER_OTLP_HEADERS: 'Bearer phc_secret_value',
        OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc',
        OTEL_TRACES_EXPORTER: 'zipkin',
        OTEL_RESOURCE_ATTRIBUTES: 'team=core',
      },
      { serviceName: 'web' }
    );

    const errors = options.configErrors ?? [];
    expect(errors.join('\n')).not.toContain('phc_secret_value');
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('OTEL_EXPORTER_OTLP_HEADERS: entry 1 is not key=value'),
        expect.stringContaining('OTEL_EXPORTER_OTLP_PROTOCOL=grpc'),
        expect.stringContaining('OTEL_TRACES_EXPORTER=zipkin'),
        expect.stringContaining('not a URL'),
        expect.stringContaining('ignored: team'),
      ])
    );
  });

  it.each([
    [{}, undefined],
    [{ OTEL_TRACES_SAMPLER: 'parentbased_always_on' }, undefined],
    [{ OTEL_TRACES_SAMPLER: 'always_off' }, AlwaysOffSampler],
    [
      { OTEL_TRACES_SAMPLER: 'parentbased_traceidratio', OTEL_TRACES_SAMPLER_ARG: '0.25' },
      TraceIdRatioBasedSampler,
    ],
  ])('maps the sampler %j', (vars, expected) => {
    const sampler = optionsFromEnv({ ...POSTHOG, ...vars }, { serviceName: 'web' }).sampler;
    if (expected) expect(sampler).toBeInstanceOf(expected);
    else expect(sampler).toBeUndefined();
  });

  it('reports a ratio out of range and samples everything instead', () => {
    const options = optionsFromEnv(
      { ...POSTHOG, OTEL_TRACES_SAMPLER: 'traceidratio', OTEL_TRACES_SAMPLER_ARG: '5' },
      { serviceName: 'web' }
    );
    expect(options.sampler).toBeUndefined();
    expect(options.configErrors).toEqual([expect.stringContaining('OTEL_TRACES_SAMPLER_ARG=5')]);
  });
});

describe('createObservability with options from the environment', () => {
  let obs: Observability | undefined;
  afterEach(async () => {
    await obs?.shutdown();
    obs = undefined;
    trace.disable();
  });

  it('reports configErrors through onDiagnostic at startup, as errors', () => {
    const onDiagnostic = vi.fn();
    obs = createObservability({ ...optionsFromEnv({}, { serviceName: 'web' }), onDiagnostic });

    expect(onDiagnostic).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('config: no traces endpoint')
    );
  });

  it('a sampler that keeps nothing drops new traces but not a traceFrom workflow step', async () => {
    // The derived parent is marked sampled, so a parent-based sampler keeps
    // the step: a Workflow trace is never half there.
    const exporter = new InMemorySpanExporter();
    obs = createObservability({
      serviceName: 'test',
      exporters: [],
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
      sampler: new AlwaysOffSampler(),
    });

    await obs.withSpan('request', async () => undefined);
    await obs.withSpan('step', async () => undefined, {
      traceFrom: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    });

    expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual(['step']);
  });
});
