/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the built app works on GitHub Pages under /woodworker-pro/.
// Stamped into Help > About, so it is easy to tell which version a browser has loaded.
const sha = (process.env.GITHUB_SHA ?? '').slice(0, 7) || 'local';
const built = new Date().toISOString();

export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify({ sha, built }) },
  plugins: [react()],
  build: {
    // The 3D library is one big file on purpose (see below); it is not worth a warning on every build.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        // The libraries go in files of their own. Their names only change when the library does, so after
        // an update of Liquidworks the browser fetches the app's own code again and keeps the rest (the 3D
        // library, React, the CAD kernel) from its cache: about a third of the download instead of all of it.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('node_modules/replicad')) return undefined;
          if (id.includes('node_modules/three/')) return 'three';
          return 'vendor';
        },
      },
    },
  },
  // Tests build real solids with the CAD kernel; slow CI machines need more than the default 5 seconds.
  test: { testTimeout: 30_000 },
});
