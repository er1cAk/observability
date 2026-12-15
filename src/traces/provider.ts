import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { Sampler, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
// `/incubating` for the reason spelled out in ../logs/provider.ts:
// `deployment.environment.name` only reached the stable root export in
// semantic-conventions 1.43, while this package supports from 1.39.
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from '@opentelemetry/semantic-conventions/incubating';

import { FilteringSpanProcessor } from './filtering-processor';
import { OverridableIdGenerator } from './id-generator';
import { RedactingSpanProcessor } from './redacting-processor';
import { createTraceSampler } from './sampler';
import { SelfFlushingSpanProcessor } from './self-flushing-processor';
import type {
  DiagnosticHandler,
  ExporterTarget,
  ScheduleBackgroundWork,
  TraceFilter,
} from '../types';
import type { Redactor } from '../redaction';

interface BuildTracerProviderOptions {
  serviceName: string;
  serviceVersion: string;
  environment: string;
  targets: ExporterTarget[];
  scheduleBackgroundWork: ScheduleBackgroundWork;
  onDiagnostic: DiagnosticHandler;
  /** Volume control. Omitted means export every span any library emits. */
  traceFilter?: TraceFilter;
  /** The host's own processors, fed after the package's exporters. */
  spanProcessors?: readonly SpanProcessor[];
  /** Rewrites every finished span before any exporter or host processor sees it. */
  redactor?: Redactor;
  /** Decides root spans; parent-based and `ignorePath` stay around it. */
  sampler?: Sampler;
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
  provider: TracerProvider;
  /** Exposed so a synthetic root span can be emitted with derived IDs. */
  idGenerator: OverridableIdGenerator;
}

/**
 * Build the tracer provider, or nothing when there is nowhere for spans to go.
 *
 * Every finished span takes one path:
 *
 *   ignoreSpan → redact → [ OTLP exporters…, host spanProcessors… ]
 *
 * wrapped in one self-flushing layer. The order is the contract:
 *
 * - The filter runs first, so a span the host declined is sent nowhere — not
 *   to the package's exporters and not to its own processors either. One
 *   decision, one meaning.
 * - Redaction runs before the fan-out, so no destination, including ones added
 *   by the host, can receive an unredacted span.
 * - Host processors come after the package's exporters. Nothing depends on
 *   that today; it is fixed so it can be relied on.
 * - Self-flushing wraps the whole thing, so a host processor with its own
 *   batch queue (PostHog's LLM processor has one) drains on the same schedule
 *   as the package's exporters, and `flush()` covers it too.
 */
export const buildTracerProvider = (
  options: BuildTracerProviderOptions
): TracerProviderBundle | undefined => {
  const traceTargets = options.targets.filter((target) => target.signal === 'traces');
  const hostProcessors = options.spanProcessors ?? [];
  if (traceTargets.length === 0 && hostProcessors.length === 0) return undefined;

  ensureContextManager(options.onDiagnostic);

  const exporting: SpanProcessor[] = traceTargets.map(
    (target) =>
      // Batched for efficiency; self-flushing (below) for reliability.
      new BatchSpanProcessor({
        exporter: withFailureReporting(
          new OTLPTraceExporter({ url: target.url, headers: target.headers }),
          options.onDiagnostic
        ),
      })
  );

  const fannedOut = new RedactingSpanProcessor([...exporting, ...hostProcessors], options.redactor);

  // Filtering wraps everything else, so a dropped span is discarded *before*
  // it is redacted or queued — it costs no work and never triggers a flush.
  const ignoreSpan = options.traceFilter?.ignoreSpan;
  const filtered = ignoreSpan ? new FilteringSpanProcessor(fannedOut, ignoreSpan) : fannedOut;

  const idGenerator = new OverridableIdGenerator();

  const ignorePath = options.traceFilter?.ignorePath;
  const rootSampler = options.sampler;

  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: options.serviceName,
      [ATTR_SERVICE_VERSION]: options.serviceVersion,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: options.environment,
    }),
    spanProcessors: [new SelfFlushingSpanProcessor(filtered, options.scheduleBackgroundWork)],
    idGenerator,
    // Left undefined when the host declares neither paths nor a sampler, so the
    // SDK keeps its own
    // default (ParentBased(AlwaysOn)) rather than this package inventing a
    // sampling policy.
    ...(ignorePath || rootSampler
      ? { sampler: createTraceSampler({ ignorePath, root: rootSampler }) }
      : {}),
  });

  return { provider, idGenerator };
};
