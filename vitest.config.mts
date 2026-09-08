import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@matchig/observability',
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    passWithNoTests: true,
  },
});
