import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
/**
 * `deployment.environment.name` COMES FROM `/incubating`, AND THAT IS NOT A
 * STYLE CHOICE.
 *
 * It was promoted to the stable root export in semantic-conventions 1.43, and
 * this package develops against 1.43 — so importing it from the root worked
 * here and nowhere else. Our own range is `^1.39.0`, and on 1.40 the symbol
 * exists ONLY under `/incubating`. A consumer that resolved 1.40 got a build
 * that died at import:
 *
 *   Export ATTR_DEPLOYMENT_ENVIRONMENT_NAME doesn't exist in target module
 *
 * `/incubating` is a superset of the root across the whole range, so this is
 * correct on 1.39 and on 1.43 alike. The stable attributes stay on the root
 * entry point, where they belong.
 */
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from '@opentelemetry/semantic-conventions/incubating';

import { RedactingLogRecordProcessor } from './redacting-processor';
import { SelfFlushingLogRecordProcessor } from './self-flushing-processor';
import type { Redactor } from '../redaction';
import type { DiagnosticHandler, ExporterTarget, ScheduleBackgroundWork } from '../types';

interface BuildProviderOptions {
  serviceName: string;
  serviceVersion: string;
  environment: string;
  targets: ExporterTarget[];
  scheduleBackgroundWork: ScheduleBackgroundWork;
  onDiagnostic: DiagnosticHandler;
  /** Rewrites every record before any exporter sees it. */
  redactor?: Redactor;
}

/**
 * OTel routes exporter failures to its internal diag logger, which is a no-op
 * unless configured — a failing export is otherwise completely silent. This
 * surfaces them through the host's diagnostic handler instead.
 */
const withFailureReporting = (
  exporter: OTLPLogExporter,
  onDiagnostic: DiagnosticHandler
): LogRecordExporter =>
  Object.assign(Object.create(exporter) as OTLPLogExporter, {
    export: (
      records: Parameters<OTLPLogExporter['export']>[0],
      resultCallback: Parameters<OTLPLogExporter['export']>[1]
    ): void => {
      exporter.export(records, (result) => {
        if (result.code !== 0) {
          onDiagnostic(
            'error',
            `log export failed, ${records.length} records dropped: ${result.error?.message ?? 'unknown error'}`
          );
        }
        resultCallback(result);
      });
    },
  });

export const buildLoggerProvider = (options: BuildProviderOptions): LoggerProvider | undefined => {
  const logTargets = options.targets.filter((target) => target.signal === 'logs');
  if (logTargets.length === 0) return undefined;

  const exporting = logTargets.map(
    (target) =>
      // Batched for efficiency; self-flushing (below) for reliability.
      new BatchLogRecordProcessor({
        exporter: withFailureReporting(
          new OTLPLogExporter({ url: target.url, headers: target.headers }),
          options.onDiagnostic
        ),
      })
  );

  // One self-flushing layer over every target, so an invocation schedules one
  // drain however many destinations it writes to.
  const processor = new SelfFlushingLogRecordProcessor(
    new RedactingLogRecordProcessor(exporting, options.redactor),
    options.scheduleBackgroundWork
  );

  return new LoggerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: options.serviceName,
      [ATTR_SERVICE_VERSION]: options.serviceVersion,
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: options.environment,
    }),
    processors: [processor],
  });
};
