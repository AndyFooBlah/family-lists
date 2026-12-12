import { defineConfig } from 'vite';

// In development the page talks to the local Firebase emulators; /api is
// proxied to the functions emulator the way Hosting rewrites it in production.
export default defineConfig({
  build: { target: 'es2022', sourcemap: false },
  server: {
    fs: { allow: ['..'] },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5001',
        rewrite: (p) => `/demo-family-lists/us-central1/api${p}`,
      },
    },
  },
});
