import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The API and the Socket.IO endpoint are proxied so the app talks to one
// origin. Set LYNK_API_URL when the backend runs somewhere else.
const api = process.env.LYNK_API_URL ?? 'http://127.0.0.1:3001';
const port = Number(process.env.PORT ?? 3000);

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port,
    strictPort: true,
    allowedHosts: [],
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/socket.io': { target: api, ws: true, changeOrigin: false },
    },
  },
});
