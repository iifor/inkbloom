/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { offlineBuild } from './scripts/offline-build';
import { perfSink } from './scripts/perf-sink';

export default defineConfig({
  base: './',
  plugins: [offlineBuild(), perfSink()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      // Keep the browser Host so the backend can verify the POST Origin through Vite.
      '/api/admin/v1': { target: 'http://127.0.0.1:5195', changeOrigin: false },
      '/api/ai-players/v1': { target: 'http://127.0.0.1:5195', changeOrigin: false },
      '/api/traveller-plan': 'http://127.0.0.1:5195',
      '/multiplayer': {
        target: 'ws://127.0.0.1:5195',
        ws: true,
        configure(proxy) {
          proxy.on('proxyReqWs', (out, req) =>
            out.setHeader('X-Real-IP', req.socket.remoteAddress ?? '127.0.0.1'),
          );
        },
      },
    },
  },
  build: {
    rollupOptions: {
      input: { game: 'index.html', admin: 'admin/index.html' },
      // three.js (including examples/jsm loaders, decoders and shaders) is most of the bundle and changes far less often than the game
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/three/') || id.includes('\\node_modules\\three\\')) return 'three';
        },
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
