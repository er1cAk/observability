import type { Attributes } from '@opentelemetry/api';

import type { DiagnosticHandler, Redaction, RedactionSite } from './types';

/**
 * What replaces text the host's `text` hook threw on.
 *
 * Redaction fails CLOSED, the opposite of `traceFilter.ignoreSpan`. A filter
 * that throws costs one extra span, which is money; a redactor that throws and
 * lets the original through costs whatever it was meant to remove, which may
 * be a token or someone's address. Losing one value is the cheaper mistake.
 */
export const REDACTION_FAILED = '[redaction failed]';

export interface Redactor {
  attributes: (attributes: Attributes, site: RedactionSite) => Attributes;
  text: (value: string) => string;
}

/**
 * Bind the host's hooks once, with failure handling, so every caller — spans,
 * events, links, log records — applies them identically.
 *
 * Reports a throwing hook once, not per value: a broken redactor would
 * otherwise drown the diagnostic channel in one line per attribute.
 */
export const createRedactor = (
  redaction: Redaction,
  onDiagnostic: DiagnosticHandler
): Redactor => {
  let failureReported = false;
  const reportFailure = (error: unknown): void => {
    if (failureReported) return;
    failureReported = true;
    onDiagnostic(
      'error',
      'redact hook threw — the affected values were dropped, not exported: ' +
        (error instanceof Error ? error.message : String(error))
    );
  };

  const text = (value: string): string => {
    if (!redaction.text) return value;
    try {
      return redaction.text(value);
    } catch (error: unknown) {
      reportFailure(error);
      return REDACTION_FAILED;
    }
  };

  const attributes = (input: Attributes, site: RedactionSite): Attributes => {
    if (!redaction.attribute) return input;
    const out: Attributes = {};
    for (const key of Object.keys(input)) {
      const value = input[key];
      if (value === undefined) continue;
      try {
        const rewritten = redaction.attribute(key, value, site);
        if (rewritten !== undefined) out[key] = rewritten;
      } catch (error: unknown) {
        // Dropped, not passed through: see REDACTION_FAILED.
        reportFailure(error);
      }
    }
    return out;
  };

  return { attributes, text };
};
