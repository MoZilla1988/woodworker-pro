/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the built app works on GitHub Pages under /woodworker-pro/.
export default defineConfig({
  base: './',
  plugins: [react()],
  // Tests build real solids with the CAD kernel; slow CI machines need more than the default 5 seconds.
  test: { testTimeout: 30_000 },
});
