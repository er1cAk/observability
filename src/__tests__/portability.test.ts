import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The property that makes this package reusable: importing the core must not
 * drag in a specific framework, platform or vendor, and must not read the
 * environment.
 *
 * `adapters/` and `presets/` are the deliberate exception — they exist to hold
 * exactly that coupling, behind subpath exports, so a host opts into it. The
 * boundary is easy to erode with one convenience import, so it is asserted
 * rather than assumed.
 */
const CORE_DIRS = ['logs', 'traces', 'errors'];
const COUPLED_DIRS = ['adapters', 'presets'];
const FORBIDDEN = [
  'next',
  '@vercel/functions',
  'cloudflare:workers',
  '@posthog/ai',
  'posthog-node',
  'posthog-js',
  'inngest',
];

const srcRoot = join(__dirname, '..');

const collect = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      return entry === '__tests__' || COUPLED_DIRS.includes(entry) ? [] : collect(full);
    }
    return full.endsWith('.ts') ? [full] : [];
  });

/** Comments explain the rule and would otherwise trip the check on themselves. */
const stripComments = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

const coreFiles = [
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

describe('package portability', () => {
  it('has core files to check', () => {
    expect(coreFiles.length).toBeGreaterThan(0);
  });

  it.each(FORBIDDEN)('core never imports %s', (dependency) => {
    const offenders = coreFiles.filter((file) =>
      new RegExp(`from '${dependency}(/|')`).test(readFileSync(file, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });

  it('core never reads process.env', () => {
    // Framework-inlined variables are frozen at build time, which once made
    // configuration unfixable without a rebuild. Config is passed in; only
    // presets resolve it from the environment.
    const offenders = coreFiles.filter((file) => /process\.env/.test(stripComments(file)));
    expect(offenders).toEqual([]);
  });

  /**
   * Why the package runs on Node and on workerd with `nodejs_compat`, and on
   * nothing else.
   *
   * `AsyncLocalStorageContextManager` needs `node:async_hooks`. Node has it;
   * workerd provides it under `nodejs_compat`; browsers and other edge runtimes
   * do not. That boundary is deliberate, but it is only honest if it is also
   * contained: were the import to spread beyond the trace pipeline, a host that
   * uses logs alone would start failing where it need not.
   */
  it('confines the async_hooks context manager to the trace pipeline', () => {
    const importers = coreFiles.filter((file) =>
      /from '@opentelemetry\/context-async-hooks'/.test(readFileSync(file, 'utf8'))
    );

    // Asserted, because `every` on an empty array passes vacuously: if the
    // import were ever renamed, the check below would keep reporting success
    // while guarding nothing.
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((file) => !file.includes('/traces/'))).toEqual([]);
  });

  it('keeps every platform and vendor dependency behind a subpath export', () => {
    for (const dir of COUPLED_DIRS) {
      expect(readdirSync(join(srcRoot, dir)).some((f) => f.endsWith('.ts'))).toBe(true);
    }
    expect(readdirSync(join(srcRoot, 'adapters'))).toEqual(
      expect.arrayContaining(['vercel.ts', 'next.ts', 'noop.ts', 'cloudflare.ts'])
    );
    expect(readdirSync(join(srcRoot, 'presets'))).toEqual(
      expect.arrayContaining(['posthog.ts', 'node.ts', 'vercel.ts', 'cloudflare.ts'])
    );
  });
});
