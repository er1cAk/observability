import { describe, it, expect, vi, beforeEach } from 'vitest';

import { createLoggerFactory } from '../logger';
import type { LogContext } from '../types';

interface EmittedRecord {
  severityText: string;
  body: string;
  attributes: Record<string, unknown>;
}

const emitted: EmittedRecord[] = [];

const otelLogger = {
  emit: (record: EmittedRecord) => emitted.push(record),
} as unknown as ReturnType<
  NonNullable<Parameters<typeof createLoggerFactory>[0]['resolveOtelLogger']>
>;

const factory = (minLevel: 'debug' | 'info' | 'warn' | 'error', onError?: () => void) =>
  createLoggerFactory({
    minLevel,
    resolveOtelLogger: () => otelLogger,
    onError,
  });

const emitAllLevels = (logger: ReturnType<ReturnType<typeof factory>>): void => {
  logger.debug('debug message');
  logger.log('log message');
  logger.warn('warn message');
  logger.error('error message');
};

const levels = (): string[] => emitted.map((r) => r.severityText);

beforeEach(() => {
  emitted.length = 0;
});

describe('severity threshold', () => {
  it('exports info and above at info — the regression this pins down', () => {
    // The original gate sat at `warn`, silently discarding every info-level
    // record in production and preview.
    emitAllLevels(factory('info')('test'));
    expect(levels()).toEqual(['INFO', 'WARN', 'ERROR']);
  });

  it('exports everything at debug', () => {
    emitAllLevels(factory('debug')('test'));
    expect(levels()).toEqual(['DEBUG', 'INFO', 'WARN', 'ERROR']);
  });

  it('exports only warn and above at warn', () => {
    emitAllLevels(factory('warn')('test'));
    expect(levels()).toEqual(['WARN', 'ERROR']);
  });

  it('mirrors every level to the host regardless of the export threshold', () => {
    // Platform log drains read stdout; gating them would blind the host.
    const mirror = vi.fn();
    createLoggerFactory({ minLevel: 'error', resolveOtelLogger: () => otelLogger, mirror })(
      'test'
    ).debug('not exported, still visible');

    expect(emitted).toHaveLength(0);
    expect(mirror).toHaveBeenCalledOnce();
  });
});

describe('attributes', () => {
  it('omits absent identity fields rather than emitting undefined', () => {
    factory('info')('test', {} as LogContext).log('no identity');

    const attributes = emitted[0]?.attributes ?? {};
    expect(attributes).not.toHaveProperty('user_id');
    expect(Object.values(attributes)).not.toContain(undefined);
  });

  it('includes identity fields when present', () => {
    factory('info')('test', { userId: 'u1', organizationId: 'o1', projectId: 'p1' }).log('hi');

    expect(emitted[0]?.attributes).toMatchObject({
      user_id: 'u1',
      organization_id: 'o1',
      project_id: 'p1',
    });
  });

  it('drops null and undefined values from structured data', () => {
    factory('info')('test').log('mixed', { kept: 'yes', nothing: null, missing: undefined });

    const attributes = emitted[0]?.attributes ?? {};
    expect(attributes).toHaveProperty('kept', 'yes');
    expect(attributes).not.toHaveProperty('nothing');
    expect(attributes).not.toHaveProperty('missing');
  });

  it('serializes non-primitives rather than emitting [object Object]', () => {
    factory('info')('test').log('nested', { payload: { a: 1 } });
    expect(emitted[0]?.attributes.payload).toBe('{"a":1}');
  });

  it('truncates oversized stacks so one record cannot sink the batch', () => {
    const error = new Error('boom');
    error.stack = 'x'.repeat(20_000);
    factory('info')('test').error(error);

    const stack = emitted[0]?.attributes.error_stack as string;
    expect(stack.length).toBeLessThan(9_000);
    expect(stack).toContain('truncated');
  });

  it('records error_type and handles string errors', () => {
    const logger = factory('info')('test');
    logger.error(new TypeError('bad type'));
    logger.error('plain string failure');

    expect(emitted[0]?.attributes.error_type).toBe('TypeError');
    expect(emitted[1]?.body).toBe('plain string failure');
  });
});

describe('error handler', () => {
  it('reports each Error object only once', () => {
    const onError = vi.fn();
    const logger = createLoggerFactory({
      minLevel: 'info',
      resolveOtelLogger: () => otelLogger,
      onError,
    })('test');

    const error = new Error('same instance');
    logger.error(error);
    logger.error(error);

    expect(onError).toHaveBeenCalledOnce();
  });

  it('never lets a throwing handler reach the caller', () => {
    const logger = createLoggerFactory({
      minLevel: 'info',
      resolveOtelLogger: () => otelLogger,
      onError: () => {
        throw new Error('vendor SDK exploded');
      },
    })('test');

    expect(() => logger.error(new Error('original'))).not.toThrow();
  });

  it('drops records silently when no provider is registered', () => {
    const logger = createLoggerFactory({
      minLevel: 'info',
      resolveOtelLogger: () => undefined,
    })('test');

    expect(() => logger.log('nowhere to go')).not.toThrow();
    expect(emitted).toHaveLength(0);
  });
});

describe('log and info', () => {
  it('are the same call, so neither name is a trap', () => {
    // Both exist because neither is universal — `console` uses `log`, pino and
    // winston use `info`. Shipping one and not the other means every consumer
    // finds the missing half at runtime.
    const logger = factory('debug')('test');

    logger.log('via log');
    logger.info('via info');

    expect(levels()).toEqual(['INFO', 'INFO']);
    expect(emitted.map((r) => r.body)).toEqual(['via log', 'via info']);
  });
});
