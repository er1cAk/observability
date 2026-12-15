import { cloudflareScheduler } from '../adapters/cloudflare';
import { nodePreset } from './node';
import type { ObservabilityConfig } from '../types';

export interface CloudflarePresetOptions {
  /**
   * The Worker's version metadata binding (`version_metadata` in the Wrangler
   * config). Its `tag`, or else its `id`, becomes `service.version`, so a span
   * can be traced back to the exact deployment that produced it.
   */
  versionMetadata?: { id: string; tag?: string };
  /** `deployment.environment.name`, e.g. `production`. Workers have no standard variable for it. */
  environment?: string;
  /**
   * Also write every record to `console`. Off by default — see below.
   */
  mirrorToConsole?: boolean;
  /** Prefix for the package's own diagnostic lines. Defaults to `[otel]`. */
  diagnosticPrefix?: string;
}

/**
 * Platform wiring for Cloudflare Workers (workerd with `nodejs_compat`).
 *
 * Mirroring to `console` is off by default, unlike `nodePreset`. On Node the
 * console is often the only place logs land, so mirroring is how a host keeps
 * them. On Workers, Workers Logs captures `console` by itself, and Cloudflare
 * can export those logs over OTLP on its own — so a Worker that mirrors *and*
 * exports through this package delivers every record twice, once per path,
 * to a backend that cannot tell them apart. Turn it on when you want records
 * in `wrangler tail` and Workers Logs and do not also export them there.
 *
 * Unlike `vercelPreset` this reads no environment: a Worker's configuration
 * arrives as `env` bindings per invocation, not as `process.env`, so the host
 * passes what it has.
 */
export const cloudflarePreset = (
  options: CloudflarePresetOptions = {}
): Partial<ObservabilityConfig> => {
  const node = nodePreset({ diagnosticPrefix: options.diagnosticPrefix });
  const version = options.versionMetadata?.tag || options.versionMetadata?.id;
  return {
    scheduleBackgroundWork: cloudflareScheduler,
    onDiagnostic: node.onDiagnostic,
    ...(options.mirrorToConsole ? { mirror: node.mirror } : {}),
    ...(version ? { serviceVersion: version } : {}),
    ...(options.environment ? { environment: options.environment } : {}),
  };
};
