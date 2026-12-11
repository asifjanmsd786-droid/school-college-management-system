import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': { target: process.env.VITE_API_PROXY || 'http://localhost:3000', changeOrigin: true },
        '/uploads': { target: process.env.VITE_API_PROXY || 'http://localhost:3000', changeOrigin: true },
        '/src/assets': { target: process.env.VITE_API_PROXY || 'http://localhost:3000', changeOrigin: true },
      },
      // HMR can be disabled in constrained environments with DISABLE_HMR=true.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
