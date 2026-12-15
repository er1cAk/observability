import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@er1c/observability',
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts', 'examples/**/*.test.ts'],
    passWithNoTests: true,
  },
});
