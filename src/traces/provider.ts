import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BasicTracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import type { SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
// `/incubating` for the reason spelled out in ../logs/provider.ts:
// `deployment.environment.name` only reached the stable root export in
// semantic-conventions 1.43, while this package supports from 1.39.
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from '@opentelemetry/semantic-conventions/incubating';

import { FilteringSpanProcessor } from './filtering-processor';
import { OverridableIdGenerator } from './id-generator';
import { createTraceSampler } from './sampler';
import { SelfFlushingSpanProcessor } from './self-flushing-processor';
import type {
  DiagnosticHandler,
  ExporterTarget,
  ScheduleBackgroundWork,
  TraceFilter,
} from '../types';

interface BuildTracerProviderOptions {
  serviceName: string;
  serviceVersion: string;
  environment: string;
  targets: ExporterTarget[];
  scheduleBackgroundWork: ScheduleBackgroundWork;
  onDiagnostic: DiagnosticHandler;
  /** Volume control. Omitted means export every span any library emits. */
  traceFilter?: TraceFilter;
}

/**
 * OTel routes exporter failures to its internal diag logger, which is a no-op
 * unless configured — a failing export is otherwise completely silent. This
 * surfaces them through the host's diagnostic handler instead.
 */
const withFailureReporting = (
  exporter: OTLPTraceExporter,
  onDiagnostic: DiagnosticHandler
): SpanExporter =>
  Object.assign(Object.create(exporter) as OTLPTraceExporter, {
    export: (
      spans: Parameters<OTLPTraceExporter['export']>[0],
      resultCallback: Parameters<OTLPTraceExporter['export']>[1]
    ): void => {
      exporter.export(spans, (result) => {
        if (result.code !== 0) {
          onDiagnostic(
            'error',
            `span export failed, ${spans.length} spans dropped: ${result.error?.message ?? 'unknown error'}`
          );
        }
        resultCallback(result);
      });
    },
  });

/**
 * Install the context manager that makes span nesting work.
 *
 * Without this, OTel's default context manager is a no-op: `startActiveSpan`
 * still runs and still exports, but no span ever sees a parent, so every span
 * becomes its own root. The result is not an error — it is a trace list full of
 * single-span traces and no waterfall, which reads like "we did not instrument
 * enough" rather than "one line of setup is missing". Given how much time this
 * codebase has lost to silent telemetry failures, it is worth doing loudly.
 */
const ensureContextManager = (onDiagnostic: DiagnosticHandler): void => {
  try {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  } catch (error: unknown) {
    onDiagnostic(
      'warn',
      'could not install the async context manager — spans will not nest: ' +
        (error instanceof Error ? error.message : String(error))
    );
  }
};

export interface TracerProviderBundle {
  provider: BasicTracerProvider;
  /** Exposed so a synthetic root span can be emitted with derived IDs. */
  idGenerator: OverridableIdGenerator;
}

export const buildTracerProvider = (
  options: BuildTracerProviderOptions
): TracerProviderBundle | undefined => {
  const traceTargets = options.targets.filter((target) => target.signal === 'traces');
  if (traceTargets.length === 0) return undefined;

  ensureContextManager(options.onDiagnostic);

  const ignoreSpan = options.traceFilter?.ignoreSpan;

  const spanProcessors = traceTargets.map((target) => {
    const exporter = withFailureReporting(
      new OTLPTraceExporter({ url: target.url, headers: target.headers }),
      options.onDiagnostic
    );

    // Batched for efficiency, self-flushing for reliability.
    const batched: SpanProcessor = new BatchSpanProcessor(exporter);

    // Filtering wraps the batch processor rather than the reverse, so a dropped
    // span is discarded *before* it reaches the queue — it never occupies batch
    // capacity and never triggers a flush of its own.
    const filtered = ignoreSpan ? new FilteringSpanProcessor(batched, ignoreSpan) : batched;

    return new SelfFlushingSpanProcessor(filtered, options.scheduleBackgroundWork);
  });

  const idGenerator = new OverridableIdGenerator();

  const ignorePath = options.traceFilter?.ignorePath;

  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: options.serviceName,
      [ATTR_SERVICE_VERSION]: options.serviceVersion,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: options.environment,
    }),
    spanProcessors,
    idGenerator,
    // Left undefined when the host declares no paths, so the SDK keeps its own
    // default (AlwaysOn) rather than this package inventing a sampling policy.
    ...(ignorePath ? { sampler: createTraceSampler({ ignorePath }) } : {}),
  });

  return { provider, idGenerator };
};
