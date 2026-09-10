import { noopScheduler } from './adapters/noop';
import type { ObservabilityConfig } from './types';

/**
 * Every defaulted value, in one visible place.
 *
 * The package is entirely config-driven: these are the defaults, and a host
 * overrides whatever it cares about. Defaults deliberately do not live scattered
 * at their use sites — two hidden defaults competing (one in the host, one in
 * the package) is precisely how an unparseable log level silently downgraded
 * preview verbosity with no diagnostic.
 */
/** The fields this package defaults. Everything else is host-supplied. */
type DefaultedKeys =
  | 'enabled'
  | 'logLevel'
  | 'flushTimeoutMs'
  | 'serviceVersion'
  | 'environment'
  | 'scheduleBackgroundWork'
  | 'slowThresholdMs';

export type Defaults = Required<Pick<ObservabilityConfig, DefaultedKeys>>;

/**
 * Every defaulted value, in one visible place.
 *
 * The package is entirely config-driven: these are the defaults, and a host
 * overrides whatever it cares about. Defaults deliberately do not live scattered
 * at their use sites — two hidden defaults competing (one in the host, one in
 * the package) is precisely how an unparseable log level silently downgraded
 * preview verbosity with no diagnostic.
 */
export const DEFAULT_CONFIG: Defaults = {
  enabled: true,
  /** Conservative: info keeps volume sane while still showing normal operation. */
  logLevel: 'info',
  /** Telemetry must never block a host indefinitely. */
  flushTimeoutMs: 3000,
  serviceVersion: 'unknown',
  environment: 'unknown',
  /** Safe everywhere; hosts on serverless platforms should override. */
  scheduleBackgroundWork: noopScheduler,
  /**
   * High enough that ordinary work stays quiet, low enough to catch anything a
   * user would notice waiting for. Per-call overrides suit operations with
   * genuinely different expectations, like AI generation.
   */
  slowThresholdMs: 2000,
};

export type ResolvedConfig = ObservabilityConfig & Defaults;

/**
 * Drop keys whose value is `undefined` so they fall through to the default.
 *
 * Hosts routinely write `logLevel: process.env.SOMETHING as LogLevel`, which is
 * `undefined` when unset. A plain spread would overwrite the default with
 * `undefined` and produce behaviour nobody configured.
 */
const definedOnly = <T extends object>(value: T): Partial<T> => {
  const result: Partial<T> = {};
  for (const [key, entry] of Object.entries(value) as Array<[keyof T, T[keyof T]]>) {
    if (entry !== undefined) result[key] = entry;
  }
  return result;
};

export const resolveConfig = (overrides: ObservabilityConfig): ResolvedConfig => ({
  ...DEFAULT_CONFIG,
  ...definedOnly(overrides),
  // Restated because `definedOnly` widens everything to optional; these two
  // have no sensible default and are guaranteed by the input type.
  serviceName: overrides.serviceName,
  exporters: overrides.exporters,
});
