import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';

import { SelfFlushingLogRecordProcessor } from './self-flushing-processor';
import type { DiagnosticHandler, ExporterTarget, ScheduleBackgroundWork } from '../types';

interface BuildProviderOptions {
  serviceName: string;
  serviceVersion?: string;
  environment?: string;
  targets: ExporterTarget[];
  scheduleBackgroundWork: ScheduleBackgroundWork;
  onDiagnostic: DiagnosticHandler;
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

  const processors = logTargets.map((target) => {
    const exporter = withFailureReporting(
      new OTLPLogExporter({ url: target.url, headers: target.headers }),
      options.onDiagnostic
    );

    // Batched for efficiency, self-flushing for reliability.
    return new SelfFlushingLogRecordProcessor(
      new BatchLogRecordProcessor(exporter),
      options.scheduleBackgroundWork
    );
  });

  return new LoggerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: options.serviceName,
      [ATTR_SERVICE_VERSION]: options.serviceVersion ?? 'unknown',
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: options.environment ?? 'unknown',
    }),
    processors,
  });
};
