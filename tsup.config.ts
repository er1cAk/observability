import { defineConfig } from 'tsup';

/**
 * Every entry is a public subpath, and the names here decide the paths in
 * `package.json#exports`. `trace-ids` is mapped explicitly because it lives under
 * `src/traces/` but is published at the top level, where it has been since before
 * the traces directory existed.
 */
const entry = {
  index: 'src/index.ts',
  'adapters/vercel': 'src/adapters/vercel.ts',
  'adapters/next': 'src/adapters/next.ts',
  'adapters/noop': 'src/adapters/noop.ts',
  'adapters/cloudflare': 'src/adapters/cloudflare.ts',
  'presets/posthog': 'src/presets/posthog.ts',
  'presets/node': 'src/presets/node.ts',
  'presets/vercel': 'src/presets/vercel.ts',
  'presets/cloudflare': 'src/presets/cloudflare.ts',
  'trace-ids': 'src/traces/trace-ids.ts',
};

export default defineConfig({
  entry,
  // The library config, not the workspace base: the base sets
  // `declaration: false` and pulls in the DOM libs, neither of which is right for
  // a published Node package.
  tsconfig: 'tsconfig.build.json',
  format: ['esm', 'cjs'],
  // Per-format declarations: `.d.ts` beside the ESM output, `.d.cts` beside the
  // CJS output. A single `.d.ts` serving both is the most common way to fail
  // `attw` — TypeScript resolves types per condition, not per package.
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: 'node22',
  platform: 'node',
  /**
   * Nothing is bundled in.
   *
   * The `@opentelemetry/*` packages are runtime dependencies and must resolve to
   * the host's copy: inlining them would give this package a private OTel
   * instance, so `trace.getTracer()` called from application code — or from any
   * other instrumented library — would resolve against a different global than
   * the provider registered here, and export nothing. `next` and
   * `@vercel/functions` are optional peers and stay external for the same reason.
   * `cloudflare:*` modules are not packages at all: workerd provides them at
   * runtime, so there is nothing to bundle.
   */
  external: [/^@opentelemetry\//, 'next', '@vercel/functions', /^cloudflare:/],
});
