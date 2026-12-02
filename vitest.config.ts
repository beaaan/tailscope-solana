import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '.',
    include: ['server/src/**/*.test.ts', 'client/src/**/*.test.ts'],
    environment: 'node',
  },
});
