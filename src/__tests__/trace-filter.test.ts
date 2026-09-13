import { SpanKind, TraceFlags, context, trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FilteringSpanProcessor } from '../traces/filtering-processor';
import { buildTracerProvider } from '../traces/provider';
import { createTraceSampler } from '../traces/sampler';

const UNTRACED = new Set(['/', '/signin']);

const ignorePath = (path: string): boolean => UNTRACED.has(path);

const exportedNames = (exporter: InMemorySpanExporter): string[] =>
  exporter.getFinishedSpans().map((span) => span.name);

describe('dropping whole traces by request path', () => {
  let exporter: InMemorySpanExporter;
  let provider: BasicTracerProvider;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
      sampler: createTraceSampler({ ignorePath }),
    });
  });

  /**
   * Mimics how Next.js opens a request span: SERVER kind, the path in
   * `http.target`, and a name that is only corrected once the request ends.
   */
  const startRequest = (target: string, name = 'GET') =>
    provider.getTracer('next.js').startSpan(name, {
      kind: SpanKind.SERVER,
      attributes: { 'http.method': 'GET', 'http.target': target },
    });

  it('does not export the root span of an untraced path', () => {
    startRequest('/').end();
    expect(exportedNames(exporter)).toEqual([]);
  });

  it('does not export the children either', () => {
    // The whole point of sampling rather than filtering at export: one refusal
    // at the root has to take the framework and auth plumbing with it, none of
    // which this package can identify by name.
    //
    // The parent context is threaded explicitly rather than through
    // `context.with`, so the assertion tests the sampler's parent handling and
    // not whether a global async context manager happens to be installed —
    // `buildTracerProvider` owns that, and it is covered in traces.test.ts.
    const root = startRequest('/');
    const scope = trace.setSpan(context.active(), root);

    const child = provider.getTracer('next.js').startSpan('render route (app) /', {}, scope);
    const grandchild = provider
      .getTracer('better-auth')
      .startSpan('hook before /get-session plugin:next-cookies', {}, trace.setSpan(scope, child));

    grandchild.end();
    child.end();
    root.end();

    expect(exportedNames(exporter)).toEqual([]);
  });

  it('matches on the path even when a query string is present', () => {
    // `/signin?reason=expired` is a real URL in this app — the expired-session
    // redirect. Comparing the raw target would miss it.
    startRequest('/signin?reason=expired').end();
    expect(exportedNames(exporter)).toEqual([]);
  });

  it('exports a path that is not on the list', () => {
    startRequest('/dashboard').end();
    expect(exportedNames(exporter)).toEqual(['GET']);
  });

  it('exports a root span that carries no path at all', () => {
    // Guards `recordSpan({ asRoot: true })`, which emits a synthetic root for a
    // workflow run. It has no `http.target`, and dropping it would delete
    // exactly the traces worth keeping.
    provider.getTracer('matchig').startSpan('inngest.run onboarding_setup').end();
    expect(exportedNames(exporter)).toEqual(['inngest.run onboarding_setup']);
  });

  it('exports a CLIENT span that happens to carry an untraced path', () => {
    // An outbound call to our own `/` must not take its whole trace down.
    provider
      .getTracer('matchig')
      .startSpan('fetch', { kind: SpanKind.CLIENT, attributes: { 'http.target': '/' } })
      .end();
    expect(exportedNames(exporter)).toEqual(['fetch']);
  });

  it('exports a span whose remote parent was sampled', () => {
    // `withSpan({ traceFrom })` fabricates a remote parent with the SAMPLED
    // flag to stitch an Inngest workflow together across invocations. If
    // ParentBasedSampler's remoteParentSampled default were overridden, every
    // Inngest trace would vanish.
    const remoteParent = trace.setSpanContext(context.active(), {
      traceId: '3f2504e04f8941d39a0c0305e82c3301',
      spanId: 'a796aba73cb1d3d2',
      traceFlags: TraceFlags.SAMPLED,
      isRemote: true,
    });

    context.with(remoteParent, () => {
      provider.getTracer('matchig').startSpan('inngest.step archetype').end();
    });

    expect(exportedNames(exporter)).toEqual(['inngest.step archetype']);
  });
});

describe('the drop inherits through real ambient context', () => {
  // The test above threads the parent by hand. This one goes through
  // `context.with`, which is how Next.js and better-auth actually nest their
  // spans — neither of them passes a context explicitly. If this regressed,
  // every child of an untraced request would start billing again.
  let exporter: InMemorySpanExporter;
  let provider: BasicTracerProvider;

  beforeEach(() => {
    // Installs the async context manager as a side effect, exactly as it does
    // in production via createObservability().
    buildTracerProvider({
      serviceName: 'test',
      serviceVersion: '0',
      environment: 'test',
      targets: [{ signal: 'traces', url: 'https://example.test/i/v1/traces' }],
      scheduleBackgroundWork: () => {},
      onDiagnostic: () => {},
    });

    exporter = new InMemorySpanExporter();
    provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
      sampler: createTraceSampler({ ignorePath }),
    });
  });

  const runRequest = (target: string): void => {
    const tracer = provider.getTracer('next.js');
    tracer.startActiveSpan(
      'GET',
      { kind: SpanKind.SERVER, attributes: { 'http.target': target } },
      (root) => {
        tracer.startActiveSpan('render route (app)', (child) => {
          provider.getTracer('matchig').startSpan('action.getProjects').end();
          child.end();
        });
        root.end();
      }
    );
  };

  it('drops the whole tree for an untraced path', () => {
    runRequest('/');
    expect(exportedNames(exporter)).toEqual([]);
  });

  it('keeps the whole tree for a traced path', () => {
    runRequest('/dashboard');
    expect(exportedNames(exporter).sort()).toEqual([
      'GET',
      'action.getProjects',
      'render route (app)',
    ]);
  });
});

describe('dropping individual framework spans', () => {
  let exporter: InMemorySpanExporter;
  let provider: BasicTracerProvider;

  /** The policy apps/web supplies, reproduced so the test exercises real rules. */
  const NEXT_PLUMBING = new Set([
    'NextNodeServer.getLayoutOrPageModule',
    'NextNodeServer.createComponentTree',
    'NextNodeServer.findPageComponents',
    'NextNodeServer.startResponse',
    'NextNodeServer.clientComponentLoading',
  ]);

  const ignoreSpan = (span: ReadableSpan): boolean => {
    const spanType = span.attributes['next.span_type'];
    if (typeof spanType === 'string' && NEXT_PLUMBING.has(spanType)) return true;
    return span.instrumentationScope.name === 'better-auth' && span.name.startsWith('hook ');
  };

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    provider = new BasicTracerProvider({
      spanProcessors: [new FilteringSpanProcessor(new SimpleSpanProcessor(exporter), ignoreSpan)],
    });
  });

  it('drops plumbing by next.span_type while its sibling survives', () => {
    provider
      .getTracer('next.js')
      .startSpan('build component tree', {
        attributes: { 'next.span_type': 'NextNodeServer.createComponentTree' },
      })
      .end();
    provider.getTracer('matchig').startSpan('action.getProjects').end();

    expect(exportedNames(exporter)).toEqual(['action.getProjects']);
  });

  it('keys on next.span_type, not the cosmetic display name', () => {
    // Next.js renames these between releases — `NextNodeServer.getLayoutOrPageModule`
    // renders as "resolve segment modules". Matching the prose would rot.
    provider
      .getTracer('next.js')
      .startSpan('some future wording', {
        attributes: { 'next.span_type': 'NextNodeServer.getLayoutOrPageModule' },
      })
      .end();

    expect(exportedNames(exporter)).toEqual([]);
  });

  it('keeps a Next span that is not plumbing', () => {
    provider
      .getTracer('next.js')
      .startSpan('GET /dashboard/page', {
        attributes: { 'next.span_type': 'BaseServer.handleRequest' },
      })
      .end();

    expect(exportedNames(exporter)).toEqual(['GET /dashboard/page']);
  });

  it("drops better-auth's hook spans but keeps its handler span", () => {
    const authTracer = provider.getTracer('better-auth');
    authTracer.startSpan('hook before /get-session plugin:next-cookies').end();
    authTracer.startSpan('hook after /get-session plugin:next-cookies').end();
    authTracer.startSpan('handler /get-session').end();

    expect(exportedNames(exporter)).toEqual(['handler /get-session']);
  });

  it('does not drop a same-named span from another library', () => {
    // The scope check is what makes the `hook ` prefix safe to use at all.
    provider.getTracer('matchig').startSpan('hook before something of ours').end();
    expect(exportedNames(exporter)).toEqual(['hook before something of ours']);
  });

  it('exports the span when the predicate throws', () => {
    // Telemetry must never break the host, and failing open is the safer
    // direction: an extra span costs money, a swallowed one costs a debugging
    // session.
    const exploding = new InMemorySpanExporter();
    const boom = vi.fn(() => {
      throw new Error('bad predicate');
    });
    const local = new BasicTracerProvider({
      spanProcessors: [new FilteringSpanProcessor(new SimpleSpanProcessor(exploding), boom)],
    });

    local.getTracer('matchig').startSpan('action.getProjects').end();

    expect(boom).toHaveBeenCalled();
    expect(exportedNames(exploding)).toEqual(['action.getProjects']);
  });

  it('forwards onStart, forceFlush and shutdown to the inner processor', () => {
    const inner: SpanProcessor = {
      onStart: vi.fn(),
      onEnd: vi.fn(),
      forceFlush: vi.fn(async () => undefined),
      shutdown: vi.fn(async () => undefined),
    };
    const processor = new FilteringSpanProcessor(inner, () => true);

    const plain = new BasicTracerProvider({ spanProcessors: [processor] });
    plain.getTracer('matchig').startSpan('anything').end();

    // onStart is never filtered — only the export handoff in onEnd is withheld.
    expect(inner.onStart).toHaveBeenCalled();
    expect(inner.onEnd).not.toHaveBeenCalled();

    void processor.forceFlush();
    void processor.shutdown();
    expect(inner.forceFlush).toHaveBeenCalled();
    expect(inner.shutdown).toHaveBeenCalled();
  });
});
