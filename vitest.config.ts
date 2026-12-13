import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Solid-modelling tests run the CAD kernel and can take several seconds on a busy machine.
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000 },
});
