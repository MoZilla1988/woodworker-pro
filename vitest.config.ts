import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The CAD kernel tests do real solid modelling; on a busy CI machine one can take more than the default 5 seconds.
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000 },
});
