import { defineConfig } from 'vite';

// Deliberately no plugins: Vite supports JSX files via esbuild in the dev pipeline.
export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173 },
});
