import { vercelScheduler } from '../adapters/vercel';
import type { LogLevel, ObservabilityConfig } from '../types';

export interface VercelPresetOptions {
  /**
   * Explicit level, when the host resolves one from its own configuration.
   *
   * Pass it here rather than spreading it after the preset: `resolveConfig`
   * strips undefined keys from the merged object, so `{ ...vercelPreset(),
   * logLevel: undefined }` would discard the preset's value and fall through to
   * the package default.
   */
  logLevel?: LogLevel;
}

interface EnvironmentHints {
  vercelEnv?: string;
  nodeEnv?: string;
}

/**
 * Decide the default export level from the deployment environment.
 *
 * `VERCEL_ENV` takes precedence because it is the only variable that separates
 * preview from production on Vercel — `NODE_ENV` is `production` for both,
 * which is what once caused preview *and* production to silently discard every
 * info-level record for three months.
 *
 * `NODE_ENV` is the fallback rather than being ignored: off Vercel (container,
 * self-hosted, CI) `VERCEL_ENV` never appears, and keying solely on it would
 * quietly run a production deployment at `debug`.
 *
 * Preview stays at `debug` deliberately — it is where debugging happens and its
 * volume is negligible.
 */
export const resolveDefaultLogLevel = ({ vercelEnv, nodeEnv }: EnvironmentHints): LogLevel => {
  if (vercelEnv) return vercelEnv === 'production' ? 'info' : 'debug';
  return nodeEnv === 'production' ? 'info' : 'debug';
};

/**
 * Platform wiring for a Vercel host: environment labelling, build identity,
 * background-work scheduling and the default level.
 *
 * Presets are the one place allowed to read `process.env`. The core never does,
 * because framework-inlined variables (`NEXT_PUBLIC_*`) are frozen at build time
 * and that once made configuration unfixable without a rebuild. The variables
 * read here are plain server variables, resolved at runtime — reading them is
 * the entire purpose of a platform preset.
 */
export const vercelPreset = (options: VercelPresetOptions = {}): Partial<ObservabilityConfig> => ({
  // Never guess: on Vercel without VERCEL_ENV the environment is genuinely
  // unknown, and labelling it "development" would hide production records
  // behind an environment filter.
  environment: process.env.VERCEL_ENV ?? (process.env.VERCEL ? 'unknown' : 'development'),
  serviceVersion: process.env.VERCEL_GIT_COMMIT_SHA ?? 'local',
  scheduleBackgroundWork: vercelScheduler,
  logLevel:
    options.logLevel ??
    resolveDefaultLogLevel({
      vercelEnv: process.env.VERCEL_ENV,
      nodeEnv: process.env.NODE_ENV,
    }),
});
