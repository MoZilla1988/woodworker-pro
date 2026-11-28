import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the built app works on GitHub Pages under /woodworker-pro/.
export default defineConfig({
  base: './',
  plugins: [react()],
});
