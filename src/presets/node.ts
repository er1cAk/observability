import type { LogMirror, ObservabilityConfig } from '../types';

export interface NodePresetOptions {
  /** Prefix for the package's own diagnostic lines. Defaults to `[otel]`. */
  diagnosticPrefix?: string;
}

/**
 * Console wiring for a Node host.
 *
 * The package never calls `console` itself — a library should not own the
 * host's output. But every Node host wants the same thing, so retyping it in
 * each project is pure boilerplate.
 *
 * Mirroring is deliberately independent of the export threshold: platform log
 * drains (Vercel, CloudWatch, journald) read stdout, so gating them would blind
 * the host even while export succeeds.
 */
export const nodePreset = (options: NodePresetOptions = {}): Partial<ObservabilityConfig> => {
  const prefix = options.diagnosticPrefix ?? '[otel]';

  const mirror: LogMirror = (level, loggerPrefix, message, data, error) => {
    const write = level === 'info' ? console.log : console[level];
    // Errors print the object so the drain keeps the stack — a message-only
    // line makes a crash look trivial.
    if (error) {
      write(loggerPrefix, error, ...(data ? [data] : []));
      return;
    }
    write(loggerPrefix, message, ...(data ? [data] : []));
  };

  return {
    mirror,
    onDiagnostic: (level, message) => {
      const write = level === 'info' ? console.log : console[level];
      write(`${prefix} ${message}`);
    },
  };
};
