import { describe, it, expect } from 'vitest';

import { resolveDefaultLogLevel } from '../presets/vercel';

describe('default log level', () => {
  it('uses info in Vercel production', () => {
    expect(resolveDefaultLogLevel({ vercelEnv: 'production', nodeEnv: 'production' })).toBe('info');
  });

  it('uses debug in Vercel preview even though NODE_ENV is production', () => {
    // The original bug: keying on NODE_ENV made preview look like production,
    // so preview silently discarded every info record for three months.
    expect(resolveDefaultLogLevel({ vercelEnv: 'preview', nodeEnv: 'production' })).toBe('debug');
  });

  it('uses info off Vercel when NODE_ENV says production', () => {
    // Container, self-hosted or CI: VERCEL_ENV never appears. Keying solely on
    // it would run a production deployment at debug.
    expect(resolveDefaultLogLevel({ nodeEnv: 'production' })).toBe('info');
  });

  it('uses debug off Vercel outside production', () => {
    expect(resolveDefaultLogLevel({ nodeEnv: 'development' })).toBe('debug');
    expect(resolveDefaultLogLevel({})).toBe('debug');
  });

  it('lets VERCEL_ENV win over NODE_ENV', () => {
    // Precedence is the point: both are set on Vercel and they disagree.
    expect(resolveDefaultLogLevel({ vercelEnv: 'preview', nodeEnv: 'production' })).toBe('debug');
    expect(resolveDefaultLogLevel({ vercelEnv: 'production', nodeEnv: 'development' })).toBe(
      'info'
    );
  });
});
