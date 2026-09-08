import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import type { LogRecordProcessor } from '@opentelemetry/sdk-logs';

import { SelfFlushingLogRecordProcessor } from '../logs/self-flushing-processor';

type TestProcessor = LogRecordProcessor & { flushes: number; emitted: number };

const createInner = (): TestProcessor => {
  const inner = {
    emitted: 0,
    flushes: 0,
    onEmit: (): void => {
      inner.emitted += 1;
    },
    forceFlush: async (): Promise<void> => {
      inner.flushes += 1;
    },
    shutdown: async (): Promise<void> => {},
  };
  return inner as unknown as TestProcessor;
};

const emit = (processor: LogRecordProcessor, times: number): void => {
  for (let i = 0; i < times; i += 1) {
    processor.onEmit({} as Parameters<LogRecordProcessor['onEmit']>[0]);
  }
};

let schedule: Mock<(promise: Promise<unknown>) => void>;

beforeEach(() => {
  schedule = vi.fn<(promise: Promise<unknown>) => void>();
});

describe('SelfFlushingLogRecordProcessor', () => {
  it('schedules exactly one flush no matter how many records are emitted', () => {
    // A job logging nine lines must not queue nine exports of one batch.
    const inner = createInner();
    emit(new SelfFlushingLogRecordProcessor(inner, schedule), 9);

    expect(inner.emitted).toBe(9);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(inner.flushes).toBe(1);
  });

  it('schedules again for the next invocation once the previous settles', async () => {
    const processor = new SelfFlushingLogRecordProcessor(createInner(), schedule);

    emit(processor, 1);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    emit(processor, 1);

    expect(schedule).toHaveBeenCalledTimes(2);
  });

  it('forwards every record to the wrapped processor', () => {
    const inner = createInner();
    emit(new SelfFlushingLogRecordProcessor(inner, schedule), 3);
    expect(inner.emitted).toBe(3);
  });

  it('never lets a failing flush surface to the caller', () => {
    const inner = createInner();
    inner.forceFlush = async (): Promise<void> => {
      throw new Error('destination unreachable');
    };
    const processor = new SelfFlushingLogRecordProcessor(inner, schedule);

    expect(() => emit(processor, 1)).not.toThrow();
  });

  it('delegates forceFlush and shutdown', async () => {
    const inner = createInner();
    const shutdown = vi.fn(async (): Promise<void> => {});
    inner.shutdown = shutdown;
    const processor = new SelfFlushingLogRecordProcessor(inner, schedule);

    await processor.forceFlush();
    await processor.shutdown();

    expect(inner.flushes).toBe(1);
    expect(shutdown).toHaveBeenCalledOnce();
  });
});
