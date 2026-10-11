import { defineConfig, loadEnv, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { cachePlugin } from './src/services/cache-middleware';
import { placesPlugin } from './src/services/places/middleware';
import { orsProxyGuard, ORS_PROXY_PREFIX } from './src/services/proxy-guard';
import { orsUsagePlugin, recordOrsCall } from './src/services/ors-usage';

/**
 * Routing and elevation are proxied through the dev server rather than called
 * from the browser: the public endpoints do not send permissive CORS headers,
 * and proxying keeps the ORS API key out of the client bundle entirely.
 *
 * The ORS proxy attaches the key to every request, so `orsProxyGuard` lets only
 * /v2/directions and /v2/snap through (403 otherwise) — under `--host` the
 * proxy is reachable from the whole LAN. `vite preview` reuses `server.proxy`,
 * and both plugins register on the preview server too.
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
    plugins: [react(), tailwindcss(), orsProxyGuard(), cachePlugin(), placesPlugin(), orsUsagePlugin()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        [ORS_PROXY_PREFIX]: {
          ...proxyTarget(env.ORS_API_URL || 'https://api.openrouteservice.org', {
            Authorization: env.ORS_API_KEY || '',
          }),
          rewrite: (p) => p.replace(/^\/api\/routing\/ors/, ''),
          // Đếm mọi lượt thực sự tới ORS — đối chiếu khi ORS báo hết quota.
          configure: (proxy) => {
            proxy.on('proxyRes', (res, req) => {
              recordOrsCall((req.url ?? '').split('?')[0] ?? '', res.statusCode ?? 0);
            });
          },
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
      // Test sinh hoạt động chạy nhiều lượt sinh đầy đủ; mặc định 5 s dễ
      // chập chờn khi máy đang tải nặng.
      testTimeout: 20_000,
    },
  };
});
