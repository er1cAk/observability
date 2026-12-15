import { describe, expect, it, vi } from 'vitest';

// The real module exists only inside workerd; the workerd suite
// (test/workerd) exercises the real one. Here it is a throwing stand-in, as
// it would be outside an invocation.
const runtimeWaitUntil = vi.fn((_promise: Promise<unknown>): void => {
  throw new Error('no invocation');
});
vi.mock('cloudflare:workers', () => ({ waitUntil: runtimeWaitUntil }));

const { cloudflareScheduler, flushAfter } = await import('../adapters/cloudflare');
const { cloudflarePreset } = await import('../presets/cloudflare');

describe('cloudflarePreset', () => {
  it('does not mirror to console unless asked', () => {
    // Workers Logs already captures console; mirroring while also exporting
    // delivers every record twice.
    expect(cloudflarePreset()).not.toHaveProperty('mirror');
    expect(cloudflarePreset({ mirrorToConsole: true }).mirror).toEqual(expect.any(Function));
  });

  it('labels the version from the version metadata binding, tag first', () => {
    expect(
      cloudflarePreset({ versionMetadata: { id: 'a1b2', tag: 'v2.0.0' } }).serviceVersion
    ).toBe('v2.0.0');
    expect(cloudflarePreset({ versionMetadata: { id: 'a1b2' } }).serviceVersion).toBe('a1b2');
    expect(cloudflarePreset()).not.toHaveProperty('serviceVersion');
  });

  it('uses the Cloudflare scheduler', () => {
    expect(cloudflarePreset().scheduleBackgroundWork).toBe(cloudflareScheduler);
  });
});

describe('cloudflareScheduler', () => {
  it('outside an invocation, runs the work detached instead of throwing', async () => {
    let ran = false;
    expect(() =>
      cloudflareScheduler(
        Promise.resolve().then(() => {
          ran = true;
        })
      )
    ).not.toThrow();
    await Promise.resolve();
    expect(ran).toBe(true);
  });
});

describe('flushAfter', () => {
  it('hands a flush to ctx.waitUntil after the work, even when the work throws', async () => {
    const flush = vi.fn(async () => undefined);
    const handed: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => void handed.push(promise) };

    await expect(flushAfter({ flush }, ctx, async () => 'response')).resolves.toBe('response');
    await expect(
      flushAfter({ flush }, ctx, async () => {
        throw new Error('handler failed');
      })
    ).rejects.toThrow('handler failed');

    // A failed request's spans are the ones most worth having.
    expect(flush).toHaveBeenCalledTimes(2);
    expect(handed).toHaveLength(2);
  });
});
