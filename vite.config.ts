import { defineConfig, loadEnv, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import { cachePlugin } from './src/services/cache-middleware';

/**
 * Routing and elevation are proxied through the dev server rather than called
 * from the browser: the public endpoints do not send permissive CORS headers,
 * and proxying keeps the ORS API key out of the client bundle entirely.
 */
const proxyTarget = (target: string, extraHeaders: Record<string, string> = {}): ProxyOptions => ({
  target,
  changeOrigin: true,
  // OpenTopoData asks callers to identify themselves.
  headers: { 'User-Agent': 'gpx-activity-generator/0.1 (personal use)', ...extraHeaders },
});

export default defineConfig(({ mode }) => {
  // Prefix '' loads every variable from .env/.env.local, not just VITE_* —
  // ORS_API_KEY deliberately has no VITE_ prefix so it never reaches the client.
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), cachePlugin()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api/routing/ors': {
          ...proxyTarget(env.ORS_API_URL || 'https://api.openrouteservice.org', {
            Authorization: env.ORS_API_KEY || '',
          }),
          rewrite: (p) => p.replace(/^\/api\/routing\/ors/, ''),
        },
        '/api/elevation': {
          ...proxyTarget(env.VITE_ELEVATION_URL || 'https://api.opentopodata.org'),
          rewrite: (p) => p.replace(/^\/api\/elevation/, ''),
        },
      },
    },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.ts'],
    },
  };
});
