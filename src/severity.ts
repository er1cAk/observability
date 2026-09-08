import { SeverityNumber } from '@opentelemetry/api-logs';

import type { LogLevel } from './types';

/** Ordering used by the export threshold. */
export const SEVERITY_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export const SEVERITY_NUMBER: Record<LogLevel, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
};

export const SEVERITY_TEXT: Record<LogLevel, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
};

/** Accepts `log` as an alias for `info`, matching common logger APIs. */
const ALIASES: Record<string, LogLevel> = {
  debug: 'debug',
  info: 'info',
  log: 'info',
  warn: 'warn',
  error: 'error',
};

export const parseLogLevel = (value: string | undefined): LogLevel | undefined => {
  if (!value) return undefined;
  return ALIASES[value.toLowerCase()];
};
