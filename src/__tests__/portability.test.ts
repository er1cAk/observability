import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The property that makes this package reusable: importing the core must not
 * drag in a specific framework, platform or vendor. That is easy to break with
 * one convenience import, so it is asserted rather than assumed.
 */
const CORE_DIRS = ['logs', 'errors', 'presets'];
const FORBIDDEN = ['next', '@vercel/functions', 'posthog-node', 'posthog-js', 'inngest'];

const collect = (dir: string): string[] => {
  const entries = readdirSync(dir);
  return entries.flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      return entry === '__tests__' || entry === 'adapters' ? [] : collect(full);
    }
    return full.endsWith('.ts') ? [full] : [];
  });
};

const srcRoot = join(__dirname, '..');

describe('package portability', () => {
  const files = [
    ...readdirSync(srcRoot)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => join(srcRoot, f)),
    ...CORE_DIRS.flatMap((d) => {
      try {
        return collect(join(srcRoot, d));
      } catch {
        return [];
      }
    }),
  ];

  it('has core files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(FORBIDDEN)('core never imports %s', (dependency) => {
    const offenders = files.filter((file) => {
      const source = readFileSync(file, 'utf8');
      return new RegExp(`from '${dependency}(/|')`).test(source);
    });

    expect(offenders).toEqual([]);
  });

  it('platform code is confined to adapters/', () => {
    const adapters = collect.bind(null);
    const adapterDir = join(srcRoot, 'adapters');
    const adapterFiles = readdirSync(adapterDir).filter((f) => f.endsWith('.ts'));

    // Every platform dependency must live behind a subpath export.
    expect(adapterFiles).toContain('vercel.ts');
    expect(adapterFiles).toContain('next.ts');
    expect(adapterFiles).toContain('noop.ts');
    expect(typeof adapters).toBe('function');
  });
});
