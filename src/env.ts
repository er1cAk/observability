import { AlwaysOffSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace';
import type { Sampler } from '@opentelemetry/sdk-trace';

import type { ExporterTarget, ObservabilityConfig } from './types';

/**
 * Where variables come from: `process.env` on Node, the `env` bindings object
 * on Workers. Only string values are read, so a Workers `env` that also holds
 * queues, KV namespaces and other bindings can be passed as it is.
 */
export type EnvSource = object;

/** What `optionsFromEnv` returns: spread it into `createObservability`. */
export type OptionsFromEnv = Pick<ObservabilityConfig, 'serviceName' | 'exporters'> &
  Pick<
    ObservabilityConfig,
    'enabled' | 'serviceVersion' | 'environment' | 'sampler' | 'configErrors'
  >;

type Signal = ExporterTarget['signal'];

const SIGNALS: Signal[] = ['traces', 'logs'];

/** The resource attributes this package applies; see `optionsFromEnv`. */
const APPLIED_RESOURCE_KEYS = new Set([
  'service.name',
  'service.version',
  'deployment.environment.name',
  'deployment.environment',
]);

const read = (env: EnvSource, name: string): string | undefined => {
  const value = (env as Record<string, unknown>)[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    // A stray `%` is taken as written rather than failing the whole list.
    return value;
  }
};

/**
 * `key=value,key2=value2`, values percent-encoded — the format the OTel spec
 * gives both `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_RESOURCE_ATTRIBUTES`.
 *
 * A malformed entry is reported by its position, never by its content: header
 * values are credentials, and the report goes to the host's console.
 */
const parsePairs = (
  value: string | undefined,
  variable: string,
  errors: string[]
): Record<string, string> => {
  const pairs: Record<string, string> = {};
  if (!value) return pairs;
  value.split(',').forEach((entry, index) => {
    if (entry.trim() === '') return;
    const at = entry.indexOf('=');
    const key = at > 0 ? entry.slice(0, at).trim() : '';
    if (!key) {
      errors.push(`${variable}: entry ${index + 1} is not key=value — ignored`);
      return;
    }
    pairs[key] = decode(entry.slice(at + 1).trim());
  });
  return pairs;
};

const exporterChosen = (env: EnvSource, signal: Signal, errors: string[]): boolean => {
  const variable = `OTEL_${signal.toUpperCase()}_EXPORTER`;
  const value = read(env, variable);
  if (!value) return true;
  const names = value.split(',').map((name) => name.trim().toLowerCase());
  if (names.includes('otlp')) return true;
  if (names.every((name) => name === 'none')) return false;
  errors.push(
    `${variable}=${value}: only "otlp" and "none" are supported — ${signal} export is off. ` +
      'For console output, use a preset’s mirror instead.'
  );
  return false;
};

const endpointFor = (env: EnvSource, signal: Signal, errors: string[]): string | undefined => {
  const specific = `OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_ENDPOINT`;
  // Per the spec, a signal-specific endpoint is used as given, and the
  // general one has `/v1/<signal>` appended.
  const url =
    read(env, specific) ??
    (() => {
      const base = read(env, 'OTEL_EXPORTER_OTLP_ENDPOINT');
      return base ? `${base.replace(/\/+$/, '')}/v1/${signal}` : undefined;
    })();
  if (!url) {
    errors.push(
      `no ${signal} endpoint: set OTEL_EXPORTER_OTLP_ENDPOINT or ${specific}, ` +
        `or OTEL_${signal.toUpperCase()}_EXPORTER=none to turn ${signal} off on purpose`
    );
    return undefined;
  }
  try {
    new URL(url);
    return url;
  } catch {
    errors.push(
      `${specific} (or OTEL_EXPORTER_OTLP_ENDPOINT) is not a URL — ${signal} export is off`
    );
    return undefined;
  }
};

const checkProtocol = (env: EnvSource, signal: Signal, errors: string[]): void => {
  for (const variable of [
    'OTEL_EXPORTER_OTLP_PROTOCOL',
    `OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_PROTOCOL`,
  ]) {
    const value = read(env, variable);
    if (value && value !== 'http/json') {
      errors.push(`${variable}=${value}: this package sends http/json only; the value is ignored`);
    }
  }
};

const samplerFrom = (env: EnvSource, errors: string[]): Sampler | undefined => {
  const name = read(env, 'OTEL_TRACES_SAMPLER')?.toLowerCase();
  const arg = read(env, 'OTEL_TRACES_SAMPLER_ARG');
  switch (name) {
    case undefined:
    case 'always_on':
    case 'parentbased_always_on':
      return undefined;
    case 'always_off':
    case 'parentbased_always_off':
      return new AlwaysOffSampler();
    case 'traceidratio':
    case 'parentbased_traceidratio': {
      const ratio = arg === undefined ? 1 : Number(arg);
      if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
        errors.push(
          `OTEL_TRACES_SAMPLER_ARG=${arg}: not a ratio between 0 and 1 — sampling every trace`
        );
        return undefined;
      }
      return new TraceIdRatioBasedSampler(ratio);
    }
    default:
      errors.push(`OTEL_TRACES_SAMPLER=${name}: not supported — sampling every trace`);
      return undefined;
  }
};

/**
 * Pipeline options from the standard OpenTelemetry environment variables.
 *
 * The package itself never reads `process.env` (see `createObservability`);
 * this reads whatever object it is handed, so the same configuration works
 * from `process.env` on Node and from `env` on Workers, where variables and
 * secrets arrive per invocation as bindings.
 *
 * Read: `OTEL_SDK_DISABLED`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`
 * (`service.name`, `service.version`, `deployment.environment.name`),
 * `OTEL_EXPORTER_OTLP_ENDPOINT` / `_HEADERS` / `_PROTOCOL` and their
 * `_TRACES_` / `_LOGS_` forms, `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`,
 * `OTEL_TRACES_SAMPLER` and `_ARG`.
 *
 * Anything set but not usable — a missing endpoint, a malformed header list,
 * an unsupported sampler — is returned in `configErrors`, which
 * `createObservability` reports through `onDiagnostic` at startup. Turning a
 * signal off on purpose is explicit (`OTEL_TRACES_EXPORTER=none`,
 * `OTEL_SDK_DISABLED=true`), so "off" and "broken" never read the same.
 *
 * Spread it after presets, so the environment wins over a preset's guess:
 *
 *   createObservability({ ...vercelPreset(), ...optionsFromEnv(process.env, { serviceName: 'web' }) })
 */
export const optionsFromEnv = (
  env: EnvSource,
  defaults: { serviceName: string }
): OptionsFromEnv => {
  const errors: string[] = [];
  const resource = parsePairs(
    read(env, 'OTEL_RESOURCE_ATTRIBUTES'),
    'OTEL_RESOURCE_ATTRIBUTES',
    errors
  );

  const ignored = Object.keys(resource).filter((key) => !APPLIED_RESOURCE_KEYS.has(key));
  if (ignored.length > 0) {
    errors.push(
      `OTEL_RESOURCE_ATTRIBUTES: only service.name, service.version and ` +
        `deployment.environment.name are applied; ignored: ${ignored.join(', ')}`
    );
  }

  const serviceName =
    read(env, 'OTEL_SERVICE_NAME') ?? resource['service.name'] ?? defaults.serviceName;
  const serviceVersion = resource['service.version'];
  const environment = resource['deployment.environment.name'] ?? resource['deployment.environment'];

  // Keys are only present when set: a spread `undefined` would erase what a
  // preset spread before this had already supplied.
  const options: OptionsFromEnv = {
    serviceName,
    exporters: [],
    ...(serviceVersion ? { serviceVersion } : {}),
    ...(environment ? { environment } : {}),
  };

  if (read(env, 'OTEL_SDK_DISABLED')?.toLowerCase() === 'true') {
    // Deliberately off: nothing else is checked, so a development machine
    // with no endpoint configured produces no errors.
    return { ...options, enabled: false };
  }

  const sharedHeaders = parsePairs(
    read(env, 'OTEL_EXPORTER_OTLP_HEADERS'),
    'OTEL_EXPORTER_OTLP_HEADERS',
    errors
  );

  for (const signal of SIGNALS) {
    if (!exporterChosen(env, signal, errors)) continue;
    checkProtocol(env, signal, errors);
    const url = endpointFor(env, signal, errors);
    if (!url) continue;
    const specificVariable = `OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_HEADERS`;
    const headers = {
      ...sharedHeaders,
      // Signal-specific values win, per the spec.
      ...parsePairs(read(env, specificVariable), specificVariable, errors),
    };
    options.exporters.push({
      signal,
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
  }

  const sampler = samplerFrom(env, errors);
  return {
    ...options,
    ...(sampler ? { sampler } : {}),
    ...(errors.length > 0 ? { configErrors: errors } : {}),
  };
};
